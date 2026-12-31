"""Optional command execution using a user's existing, authenticated sandbox CLI."""

from pathlib import Path
import os
import re
import shlex
import shutil
import subprocess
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
        return "available" if ok else "unavailable"
    except (OSError, subprocess.TimeoutExpired):
        return "unavailable"


def snapshot(path):
    # Export regular committed files only. Never include .git, untracked changes, links or local CLI state.
    sha = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], text=True).strip()
    with tempfile.TemporaryFile() as raw:
        subprocess.run(["git", "archive", "--format=tar", sha], stdout=raw, check=True)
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
    return sha


def common_dir(path):
    git = subprocess.run(
        ["git", "-C", str(path), "rev-parse", "--git-common-dir"], capture_output=True, text=True, timeout=10
    )
    if git.returncode:
        return None
    return (Path(path) / git.stdout.strip()).resolve()


def execute(db, member, root, thread, machine, command, allowed):
    # A separate T3 worktree still shares the approved repository's Git directory.
    current = common_dir(Path.cwd())
    if not current or current not in {common_dir(p) for p in allowed if p}:
        raise ValueError("Run from the task repository or its linked worktree")
    provider, sandbox = machine
    validate(provider, sandbox)
    cli = executable(provider)
    if not cli:
        raise ValueError("Install and sign in to " + provider + " on this Mac")
    directory = "/tmp/relay-" + uuid.uuid4().hex
    archive = directory + ".tar"
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "source.tar"
        commit = snapshot(path)
        meta = dict(provider=provider, sandbox=sandbox, commit=commit, command=digest(command))
        with db:
            record(db, member, "remote start", root, thread, provider, meta)
        copy = [cli, "scp"] if provider == "boat" else [cli, "sandbox", "cp"]
        script = (
            "set -eu; mkdir "
            + directory
            + "; trap 'rm -rf "
            + directory
            + " "
            + archive
            + "' EXIT; cd "
            + directory
            + "; tar -xf "
            + archive
            + "; sh -c "
            + shlex.quote(command)
        )
        run = (
            [cli, "exec", sandbox, "--timeout", "600", "--"]
            if provider == "boat"
            else [cli, "sandbox", "exec", sandbox, "--"]
        ) + ["sh", "-c", script]
        code = 1
        try:
            subprocess.run(
                [*copy, str(path), sandbox + ":" + archive], timeout=120, check=True, stdin=subprocess.DEVNULL
            )
            code = subprocess.run(run, timeout=630, stdin=subprocess.DEVNULL).returncode
        finally:
            with db:
                record(db, member, "remote exit", root, thread, str(code), meta)
        return code if code >= 0 else 1
