"""Explicit local review of committed T3 worktrees. No push or destructive reset."""
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

from operations import digest, record


class ReviewFailure(Exception):
    pass


def git(cwd, *args):
    run = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, timeout=20)
    if run.returncode:
        raise ReviewFailure((run.stderr or run.stdout).decode(errors="replace")[:1400])
    return run.stdout.decode(errors="replace").strip()


def clean(path):
    if git(path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"):
        raise ReviewFailure(f"Commit or move pending changes in {path.name} before combining work.")
    return git(path, "rev-parse", "--verify", "HEAD")


def worktrees(project):
    return {Path(row[9:]).resolve() for row in
            git(project, "worktree", "list", "--porcelain", "-z").split("\0")
            if row.startswith("worktree ")}


def review(db, req):
    try:
        return integrate(db, req)
    except (ReviewFailure, OSError, subprocess.SubprocessError) as exc:
        return {"ready": False, "error": str(exc)[:1500]}


def save(db, root, topic, preview):
    db.execute("""INSERT INTO review_history(root,topic,revision,data) VALUES (?,?,?,?)
               ON CONFLICT(root,revision) DO UPDATE SET data=excluded.data""",
               (root, topic, preview["commit"], json.dumps(preview)))


def load(db, root, revision=""):
    row = db.execute("""SELECT id,data,checks FROM review_history
                        WHERE root=? AND (?='' OR revision=?) ORDER BY id DESC LIMIT 1""",
                     (root, revision, revision)).fetchone()
    if not row:
        return 0, {}, {"status": "untested"}
    checks = json.loads(row[2]) if row[2] else {"status": "untested"}
    if checks.get("pending"):
        # A killed verifier has no exit receipt. Its 10 minute command deadline
        # must not leave a permanent lock on the review.
        age = datetime.now(timezone.utc) - datetime.fromisoformat(checks["at"])
        if age.total_seconds() > 660:
            checks.update(pending=False, reason="Verification ended without a recorded exit.")
    return row[0], json.loads(row[1]), checks


def display(db, root, project, revision="", historical=False):
    index, preview, tests = load(db, root, revision)
    if not preview or preview["project"] != str(project):
        raise ReviewFailure("No saved review for this repository.")
    result = dict(preview, tests=tests, historical=historical, canUndo=False)
    result.pop("workers", None)
    for field, order in (("previous", "<? ORDER BY id DESC"), ("next", ">? ORDER BY id ASC")):
        neighbor = db.execute("SELECT revision FROM review_history WHERE root=? AND id" +
                              order + " LIMIT 1", (root, index)).fetchone()
        if neighbor:
            result[field] = neighbor[0]
    if preview["applied"] and not preview.get("reverted"):
        result["canUndo"] = (git(project, "rev-parse", "HEAD") == preview["commit"] and
                             git(project, "rev-parse", "--abbrev-ref", "HEAD") == preview["branch"])
    # Recreate a single bounded patch on demand. The journal contains only metadata.
    with tempfile.TemporaryFile() as output:
        subprocess.run(["git", "-C", str(project), "diff", "--no-ext-diff", "--no-textconv",
                        "--no-color", preview["base"], preview["commit"]], stdout=output,
                       check=True, timeout=20)
        output.seek(0)
        patch = output.read(65537)
    return dict(result, patch=patch[:65536].decode(errors="replace"), truncated=len(patch) > 65536)


def integrate(db, req):
    project = Path(req["project"]).resolve(strict=True)
    topic = root = req["root"]
    if req.get("projectRoot") and project != Path(req["projectRoot"]).resolve(strict=True):
        root += "/" + digest(str(project))
    if Path(git(project, "rev-parse", "--show-toplevel")).resolve() != project:
        raise ReviewFailure("Choose the repository root.")
    db.execute("""CREATE TABLE IF NOT EXISTS review_history(
               id INTEGER PRIMARY KEY, root TEXT, topic TEXT, revision TEXT, data TEXT,
               checks TEXT, UNIQUE(root,revision))""")
    db.execute("CREATE INDEX IF NOT EXISTS review_order ON review_history(root,id)")
    _, prior, _ = load(db, root)
    if not prior and db.execute("SELECT 1 FROM sqlite_master WHERE name='reviews'").fetchone():
        # Import the single Build 17 preview without removing its original Git ref.
        legacy = db.execute("SELECT data FROM reviews WHERE root=?", (root,)).fetchone()
        if legacy and json.loads(legacy[0])["project"] == str(project):
            prior = json.loads(legacy[0])
            save(db, root, topic, prior)

    if req["op"] == "review" and "historyCommit" in req:
        return display(db, root, project, req["historyCommit"], historical=True)
    tip = clean(project)
    branch = git(project, "symbolic-ref", "--short", "HEAD")
    if req["op"] == "undo":
        _, applied, _ = load(db, root, req["commit"])
        if not (applied.get("applied") and not applied.get("reverted") and
                applied["commit"] == req["commit"] == tip and
                applied["project"] == str(project) and applied["branch"] == branch):
            raise ReviewFailure("The checkout has moved. Review the branch before reverting.")
        git(project, "revert", "--no-edit", "-m", "1", tip)
        applied["reverted"] = git(project, "rev-parse", "HEAD")
        save(db, root, topic, applied)
        return {"ready": True, "undone": True, "commit": applied["reverted"], "branch": branch}

    paths = {Path(value).resolve(strict=True) for value in req["paths"]}
    if not paths or not paths.issubset(worktrees(project) - {project}):
        raise ReviewFailure("A worktree is missing or belongs to a different repository.")
    workers = {str(path): clean(path) for path in paths}
    heads = sorted(set(workers.values()) - {tip})
    # Validate every source before reusing even an already applied review.
    matches = (prior and prior["branch"] == branch and prior["project"] == str(project)
               and (prior["commit"] if prior["applied"] else prior["base"]) == tip
               and (prior["workers"] == workers if "workers" in prior else
                    prior["heads"] == sorted(set(workers.values()) - {prior["base"]})))
    if req["op"] == "apply":
        if not matches or prior["applied"] or prior["commit"] != req["commit"]:
            raise ReviewFailure("Work changed since review. Check the combined diff again.")
        _, _, tests = load(db, root, prior["commit"])
        if req.get("testId", tests.get("id")) != tests.get("id") or tests.get("pending"):
            raise ReviewFailure("Verification changed or is still running. Refresh the review and tests.")
        if tests["status"] == "fail":
            raise ReviewFailure("Verification failed. Fix the changes or rerun the checks.")
        passed = (tests["status"] == "pass" and tests.get("commit") == prior["commit"]
                  and tests.get("exit") == 0)
        if not passed and req.get("override") is not True:
            raise ReviewFailure("No passing test recorded. Run verification or explicitly apply untested.")
        git(project, "merge", "--ff-only", prior["commit"])
        prior.update(applied=True, override=not passed)
        save(db, root, topic, prior)
        return display(db, root, project)
    if matches:
        return display(db, root, project)

    merged = tip
    for head in heads:
        tree = git(project, "merge-tree", "--write-tree", merged, head).splitlines()[0]
        merged = git(project, "commit-tree", tree, "-p", merged, "-p", head,
                     "-m", "Relay review")
    files = git(project, "diff", "--name-only", tip, merged).splitlines()
    if not files:
        raise ReviewFailure("There are no committed changes to combine.")
    git(project, "diff", "--check", tip, merged)
    # First parent is always the original tip so one revert undoes the task.
    parents = [arg for head in [tip, *heads] for arg in ("-p", head)]
    commit = git(project, "commit-tree", tree, *parents, "-m", "Integrate Relay task " + root)
    git(project, "update-ref", "refs/relay/history/" + commit, commit)
    combined = git(project, "diff", "--no-ext-diff", "--stat", tip, commit)
    preview = {"ready": True, "base": tip, "commit": commit, "branch": branch,
               "project": str(project), "files": files, "heads": heads, "workers": workers,
               "summary": combined[:12000], "applied": False}
    save(db, root, topic, preview)
    return display(db, root, project)


def verify(db, member, commit, command):
    """Called from the verifier's shell, under its own permissions, never from the GUI pipe."""
    row = db.execute("""SELECT id,topic,data FROM review_history WHERE revision=?
                      AND id=(SELECT MAX(h.id) FROM review_history h WHERE h.root=review_history.root)""",
                     (commit,)).fetchone()
    if not row or not command.strip():
        raise ValueError("Choose a current review and a test command.")
    index, topic, data = row
    preview = json.loads(data)
    project = Path(preview["project"])
    cwd = Path.cwd()
    if preview["applied"] or cwd not in worktrees(project) - {project}:
        raise ValueError("Run verification in a separate checkout of the current review.")

    check = dict(id=uuid.uuid4().hex, status="untested", commit=commit, command=digest(command))
    def receipt(action):
        check["at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        check["pending"] = action == "test start"
        with db:
            # A slower run cannot replace a result requested more recently.
            db.execute("""UPDATE review_history SET checks=? WHERE id=?
                          AND (? OR json_extract(checks,'$.id')=?)""",
                       (json.dumps(check), index, action == "test start", check["id"]))
            record(db, member, action, topic, detail=f"{check['status']} · {commit}", evidence=check)
    code = 1
    receipt("test start")
    try:
        if clean(cwd) != commit:
            raise ReviewFailure("The verification checkout does not match the reviewed commit.")
        code = subprocess.run(["sh", "-c", command], stdin=subprocess.DEVNULL, timeout=600).returncode
        check["exit"] = code
        if clean(cwd) != commit:
            raise ReviewFailure("The verification checkout moved while testing.")
        if code < 0 or code >= 126:
            raise ReviewFailure("Test command unavailable or interrupted.")
        check["status"] = "pass" if code == 0 else "fail"
    except (ReviewFailure, OSError, subprocess.SubprocessError) as exc:
        check["reason"] = str(exc) if isinstance(exc, ReviewFailure) else "Verification interrupted."
        print(check["reason"], file=sys.stderr)
        code = 1
    finally:
        receipt("test exit")
    return code
