"""Explicit local review of committed T3 worktrees. No push or destructive reset."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile


class ReviewFailure(Exception):
    pass


def git(cwd, *args):
    run = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, timeout=20)
    if run.returncode:
        raise ReviewFailure((run.stderr or run.stdout).decode(errors="replace")[:1400])
    return run.stdout.decode(errors="replace").strip()


def clean(path):
    if git(path, "status", "--porcelain"):
        raise ReviewFailure(f"Commit or move pending changes in {path.name} before combining work.")
    return git(path, "rev-parse", "--verify", "HEAD")


def review(db, req):
    try:
        return integrate(db, req)
    except (ReviewFailure, OSError, subprocess.SubprocessError) as exc:
        return {"ready": False, "error": str(exc)[:1500]}


def integrate(db, req):
    project = Path(req["project"]).resolve(strict=True)
    # One review per topic and physical repository. Keep old primary reviews readable.
    root = req["root"]
    if req.get("projectRoot") and project != Path(req["projectRoot"]).resolve(strict=True):
        root += "/" + hashlib.sha256(str(project).encode()).hexdigest()
    if Path(git(project, "rev-parse", "--show-toplevel")).resolve() != project:
        raise ReviewFailure("Choose the repository root.")
    tip = clean(project)
    branch = git(project, "symbolic-ref", "--short", "HEAD")
    db.execute("CREATE TABLE IF NOT EXISTS reviews(root TEXT PRIMARY KEY, data TEXT)")
    saved = db.execute("SELECT data FROM reviews WHERE root=?", (root,)).fetchone()
    prior = json.loads(saved[0]) if saved else {}
    if req["op"] == "undo":
        if not (prior.get("applied") and prior["commit"] == req["commit"] == tip and
                prior["project"] == str(project) and prior["branch"] == branch):
            raise ReviewFailure("The checkout has moved. Review the branch before reverting.")
        git(project, "revert", "--no-edit", "-m", "1", tip)
        db.execute("DELETE FROM reviews WHERE root=?", (root,))
        return {"ready": True, "undone": True}
    if req["op"] == "review" and prior.get("applied") and prior["commit"] == tip:
        return prior
    registered = {Path(row[9:]).resolve() for row in
                  git(project, "worktree", "list", "--porcelain", "-z").split("\0")
                  if row.startswith("worktree ")}
    paths = {Path(value).resolve(strict=True) for value in req["paths"]}
    if not paths or not paths.issubset(registered - {project}):
        raise ReviewFailure("A worktree is missing or belongs to a different repository.")
    heads = sorted(set(clean(path) for path in paths) - {tip})
    if req["op"] == "apply":
        if (not prior or prior["commit"] != req["commit"] or prior["base"] != tip or
                prior["heads"] != heads or prior["branch"] != branch or prior["project"] != str(project)):
            raise ReviewFailure("Work changed since review. Check the combined diff again.")
        git(project, "merge", "--ff-only", prior["commit"])
        prior["applied"] = True
        db.execute("UPDATE reviews SET data=? WHERE root=?", (json.dumps(prior), root))
        return prior

    merged = tip
    for head in heads:
        # Compute a real three-way merge without changing any user's checkout.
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
    ref = "refs/relay/reviews/" + hashlib.sha256(root.encode()).hexdigest()
    git(project, "update-ref", ref, commit)
    combined = git(project, "diff", "--no-ext-diff", "--stat", tip, commit)
    preview = {"ready": True, "base": tip, "commit": commit, "branch": branch,
               "project": str(project), "files": files, "heads": heads, "summary": combined[:12000],
               "applied": False}
    db.execute("INSERT OR REPLACE INTO reviews VALUES (?,?)", (root, json.dumps(preview)))
    # Keep the patch out of history. Only return a bounded preview to WebKit.
    with tempfile.TemporaryFile() as output:
        subprocess.run(["git", "-C", str(project), "diff", "--no-ext-diff", "--no-textconv",
                        "--no-color", tip, commit], stdout=output, check=True, timeout=20)
        output.seek(0)
        patch = output.read(65537)
    return dict(preview, patch=patch[:65536].decode(errors="replace"), truncated=len(patch) > 65536)
