"""Optional command execution using a user's existing, authenticated sandbox CLI."""

from pathlib import Path
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
import tempfile
import uuid
import tarfile
from operations import record, digest


def validate(provider, sandbox):
    if provider not in ("boat", "daytona") or not re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}", sandbox):
        raise ValueError("Choose Boat or Daytona and a valid sandbox ID")


def executable(provider):
    path = os.environ.get("PATH", "") + ":/usr/local/bin:/opt/homebrew/bin:" + str(Path.home() / ".local/bin")
    return shutil.which(provider, path=path)


def probe(provider, sandbox):
    validate(provider, sandbox)
    cli = executable(provider)
    if not cli:
        return "missing"
    try:
        cmd = [cli, "info", sandbox] if provider == "boat" else [cli, "sandbox", "get", sandbox]
        ok = (
            subprocess.run(
                cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8
            ).returncode
            == 0
        )
        return "metadata" if ok else "unavailable"
    except (OSError, subprocess.TimeoutExpired):
        return "unavailable"


def checkout(meta):
    sha = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], text=True, timeout=15).strip()
    if meta.setdefault("commit", sha) != sha:
        raise ValueError("The checkout moved. Review the new commit before testing.")
    changes = subprocess.check_output(
        ["git", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all",
         "--ignore-submodules=none"], timeout=20,
    ).decode(errors="replace").split("\0")[:-1]
    if changes:
        meta.update(dirtyCount=len(changes), dirty=[s[3:243] for s in changes[:32]])
        raise ValueError("Local edits excluded. Commit or move these changes before uploading.")


def snapshot(path, meta=None):
    if meta is None:
        meta = {}
    checkout(meta)
    sha = meta["commit"]
    excluded = set(subprocess.check_output(
        ["git", "ls-tree", "-rz", "--name-only", "--full-tree", sha], timeout=20,
    ).decode(errors="replace").split("\0")[:-1])
    # Export regular committed files only. Never include .git, untracked changes, links or local CLI state.
    with tempfile.TemporaryFile() as raw:
        subprocess.run(["git", "archive", "--format=tar", sha], stdout=raw, check=True, timeout=120)
        raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r:") as src, tarfile.open(path, "w") as dest:
            for entry in src:
                name = Path(entry.name)
                if (
                    not entry.isfile()
                    or name.is_absolute()
                    or ".." in name.parts
                    or any(
                        re.fullmatch(
                            r"(?i)\.git|\.env.*|\.npmrc|\.pypirc|\.netrc|.*\.(pem|key|p12|pfx)|id_(rsa|ed25519)|credentials.*",
                            part,
                        )
                        for part in name.parts
                    )
                ):
                    continue
                dest.addfile(entry, src.extractfile(entry))
                excluded.discard(entry.name)
    meta.update(excludedCount=len(excluded), excluded=[s[:240] for s in sorted(excluded)[:32]])
    checkout(meta)
    return sha


def common_dir(path):
    git = subprocess.run(
        ["git", "-C", str(path), "rev-parse", "--git-common-dir"], capture_output=True, text=True, timeout=10
    )
    if git.returncode:
        return None
    return (Path(path) / git.stdout.strip()).resolve()


def stopped(db, thread, post):
    # A retry can reuse a thread. Never resume this command under the new assignment.
    return not db.execute("""SELECT 1 FROM cursors JOIN seats USING(thread)
                             WHERE thread=? AND post=? AND NOT stopped""", (thread, post)).fetchone()


def run_cli(db, thread, post, args, timeout):
    if stopped(db, thread, post):
        raise ValueError("Assignment stopped.")
    deadline = time.monotonic() + timeout
    with subprocess.Popen(args, stdin=subprocess.DEVNULL) as cli:
        try:
            while True:
                try:
                    return cli.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    if stopped(db, thread, post):
                        raise ValueError("Assignment stopped.")
                    if time.monotonic() >= deadline:
                        raise ValueError("Sandbox CLI timed out.")
        finally:
            if cli.poll() is None:
                cli.kill()


def remote_command(directory, command):
    # The sandbox owns the child PID. A separate request can ask its wrapper to
    # stop. Neither terminating the local CLI nor seeing a signal proves exit.
    return f"""
set -eu
umask 077
dir={directory}
mkdir "$dir"
trap 'rm -rf "$dir" "$dir.tar" "$dir.stop"' EXIT
cd "$dir"
tar -xf "$dir.tar"
if test -f "$dir.stop"; then echo skipped > "$dir.result"; exit 0; fi
sh -c {shlex.quote(command)} &
job=$!
while kill -0 "$job" 2>/dev/null; do
    if test -f "$dir.stop"; then
        kill -TERM "$job" 2>/dev/null || true
        wait "$job" || true
        echo stopped > "$dir.result"
        exit 0
    fi
    sleep 1
done
code=0
wait "$job" || code=$?
echo "$code" > "$dir.result"
"""


def remote_result(prefix, directory, cancel):
    # Read the command's exit marker independently of the transport's exit code.
    query = f'dir={directory}; '
    if cancel:
        query += ('touch "$dir.stop"; rm -f "$dir.tar"; for n in 1 2 3 4; do '
                  'test -s "$dir.result" && break; sleep 1; done; ')
    query += 'test -s "$dir.result" && cat "$dir.result" && rm -f "$dir.result" "$dir.stop"'
    result = subprocess.run([*prefix, "sh", "-c", query], stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=12)
    return result.stdout.strip() if result.returncode == 0 else b""


def execute(db, member, root, thread, machine, command, allowed, post=None):
    # A separate T3 worktree still shares the approved repository's Git directory.
    current = common_dir(Path.cwd())
    if not current or current not in {common_dir(p) for p in allowed if p}:
        raise ValueError("Run from the task repository or its linked worktree")
    provider, sandbox = machine
    validate(provider, sandbox)
    if post is None:
        assignment = db.execute("SELECT post FROM seats WHERE thread=?", (thread,)).fetchone()
        if assignment:
            post = assignment[0]
    meta = dict(provider=provider, sandbox=sandbox, post=post, command=digest(command),
                status="untested", id=uuid.uuid4().hex)
    directory = "/tmp/relay-" + meta["id"]
    try:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "source.tar"
            snapshot(path, meta)
            cli = executable(provider)
            if not cli:
                raise ValueError("Install and sign in to " + provider + " on this Mac")
            if not command.strip() or stopped(db, thread, post):
                raise ValueError("Missing command or stopped assignment.")
            copy = [cli, "scp"] if provider == "boat" else [cli, "sandbox", "cp"]
            prefix = ([cli, "exec", sandbox, "--timeout", "600", "--"] if provider == "boat"
                      else [cli, "sandbox", "exec", sandbox, "--"])
            print("Testing", meta["commit"], "· excluded", meta["excludedCount"], meta["excluded"], flush=True)
            record(db, member, "remote start", root, thread, provider, meta)
            archive = directory + ".tar"
            try:
                if run_cli(db, thread, post, [*copy, str(path), sandbox + ":" + archive], 120):
                    raise ValueError("Sandbox upload failed.")
                checkout(meta)
            except (OSError, subprocess.SubprocessError, ValueError):
                # A partial upload or a changed source can prevent the shell's EXIT trap.
                meta["archiveCleanup"] = "unconfirmed"
                cleanup = subprocess.run([*prefix, "rm", "-f", archive], stdin=subprocess.DEVNULL,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12)
                if cleanup.returncode == 0:
                    meta["archiveCleanup"] = "removed"
                raise
            interrupted = True
            try:
                run = [*prefix, "sh", "-c", remote_command(directory, command)]
                meta["cliExit"] = run_cli(db, thread, post, run, 630)
                interrupted = meta["cliExit"] < 0 or stopped(db, thread, post)
            finally:
                if interrupted:
                    meta["remoteStop"] = "unconfirmed"
                marker = remote_result(prefix, directory, interrupted)
                if marker == b"skipped":
                    meta["remoteStop"] = "command skipped before start"
                elif marker == b"stopped":
                    meta["remoteStop"] = "command exited · child processes unverified"
                elif interrupted and marker.isdigit():
                    meta["remoteStop"] = "command finished before stop"
            if interrupted or not marker.isdigit() or len(marker) > 3:
                raise ValueError("No verified command result. Check the sandbox separately.")
            code = meta["exit"] = int(marker)
            if code >= 126:
                raise ValueError("Remote command unavailable or interrupted.")
            meta["status"] = "pass" if code == 0 else "fail"
            return code
    except (OSError, subprocess.SubprocessError, ValueError, tarfile.TarError) as exc:
        meta["reason"] = str(exc) if isinstance(exc, ValueError) else "Sandbox or Git operation failed."
        return 1
    finally:
        detail = f"{meta['status']} · {meta.get('commit', 'no commit')}"
        if meta.get("reason"):
            detail += " · " + meta["reason"]
        if meta.get("remoteStop"):
            detail += " · " + meta["remoteStop"]
        print(detail, file=sys.stderr)
        record(db, member, "remote exit", root, thread, detail, meta)
