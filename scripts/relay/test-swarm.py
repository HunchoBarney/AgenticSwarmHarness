"""Exercise the real SwarmChat server and eight independent authenticated clients."""
import json
import os
import select
from pathlib import Path
import subprocess
import sys
import tempfile

host = Path(sys.argv[1]).resolve()
members = ["Maya", "Rowan", "Pixel", "Scout", "Ethan", "Ember", "Atlas", "Nora"]
workers = [{"name": n, "threadId": n, "messageId": "message-" + n} for n in members]


def check_integration():
    from tempfile import TemporaryDirectory
    with TemporaryDirectory() as tmp:
        project = Path(tmp) / "project"
        project.mkdir()
        def git(cwd, *args):
            return subprocess.check_output(["git", "-C", str(cwd), *args], text=True).strip()
        git(project, "init", "-q")
        git(project, "config", "user.name", "Test")
        git(project, "config", "user.email", "test@localhost")
        def edit(cwd, name, text):
            (cwd / name).write_text(text + "\n")
            git(cwd, "add", name)
            git(cwd, "commit", "-qm", text)
        edit(project, "base", "initial")
        initial = git(project, "rev-parse", "HEAD")
        paths = []
        for n in ("Maya", "Rowan"):
            folder = Path(tmp) / n
            git(project, "worktree", "add", "-qb", n, str(folder))
            edit(folder, n, "one change")
            paths.append(str(folder))
        inputs = dict(project=str(project), paths=paths, root=topic["root"])
        preview = call("review", **inputs)
        assert preview["ready"] and len(preview["files"]) == 2
        assert "+one change" in preview["patch"] and not preview["truncated"]
        assert git(project, "rev-parse", "HEAD") == initial
        (project / "base").write_text("unstaged")
        assert not call("apply", commit=preview["commit"], **inputs)["ready"]
        (project / "base").write_text("initial\n")
        assert call("apply", commit=preview["commit"], **inputs)["ready"]
        assert (project / "Maya").exists() and (project / "Rowan").exists()
        assert call("undo", commit=preview["commit"], **inputs)["ready"]
        assert git(project,"diff",initial,"HEAD") == ""
        for path in paths:
            edit(Path(path), "base", path)
        assert not call("review", **inputs)["ready"]
        print("PASS isolated branches, clean preview, dirty refusal, apply, undo and conflict")


with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home)
    for round_number in (1, 2):
        proc = subprocess.Popen([sys.executable, "-I", "-B", str(host), "--events"], text=True, stderr=subprocess.PIPE,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
        def call(op, **data):
            payload = {"repo": "A", "agents": members, "op": op, **data}
            print(json.dumps(payload), file=proc.stdin, flush=True)
            return json.loads(proc.stdout.readline())["value"]

        try:
            topic = call("post", key="first", text="Test case", workers=workers)
            def expect_notification():
                assert select.select([proc.stderr], [], [], 5)[0], "No native notification"
                assert proc.stderr.read(1) == "."
            # Retrying the same key after restart returns the existing post.
            if round_number == 1:
                expect_notification()
            def chat(name, *args):
                path = (Path(home) / "Library/Application Support/Relay/SwarmChat"
                        / topic["folder"] / name.lower() / "swarmchat")
                return subprocess.check_output([str(path), *args], env=env, text=True)
            for member in members:
                if round_number==1:
                    assert "Test case" in chat(member, "home", topic["root"])
                    assert "No new" in chat(member, "home", topic["root"])
                else:
                    assert "Test case" in chat(member, "read", "--thread", topic["root"])
            if round_number == 1:
                check_integration()
                chat("Maya", "send", "#home", "I will take search @Rowan", "--reply-to", topic["root"])
                assert "take search" in chat("Rowan", "home", topic["root"])
                chat("Rowan", "send", "#home", "I will test search", "--reply-to", topic["root"])
                assert "test search" in chat("Maya", "home", topic["root"])
            for key in ("first update", "next update", "next update"):
                call("update", key="first", source=key, messageId="message-Maya", text=key)
            data = call("read")
            assert [m["author"] for m in data["messages"][:5]] == ["Karan", "Maya", "Rowan", "Maya", "Maya"]
            assert set(data["messages"][0]["seen"]) == set(members)
            assert "Rowan" in data["messages"][1]["seen"]
            assert "Maya" in data["messages"][2]["seen"]
            assert len(set(m["root"] for m in data["messages"])) == 1
            assert not call("read", repo="B")["messages"]
            if round_number == 1:
                # A member can be paused with an update still in flight.
                call("update", key="first", source="final", messageId="message-Maya",
                     text="Changes verified", agents=[n for n in members if n != "Maya"])
                assert call("read")["messages"][-1]["text"] == "Changes verified"
                call("update", key="first", source="final", messageId="message-Maya", text="Changes verified")
                data = call("read")
                assert len(data["messages"]) == 6
                assert call("read", revision=data["revision"]) is None
                chat("Maya", "send", "#home", "@Rowan check boundary 93", "--reply-to", topic["root"])
                inbox = call("inbox")
                rowan = next(d for d in inbox if d["threadId"] == "Rowan")
                assert "boundary 93" in rowan["text"] and rowan["direct"]
                assert all("boundary 93" not in d["text"] for d in inbox if d["threadId"] == "Maya")
                call("ack", delivery=rowan["delivery"], status="sent")
                assert not any(d["threadId"] == "Rowan" for d in call("inbox"))
                call("state", key="first", messageId="message-Rowan", state="completed")
                call("state", key="first", messageId="message-Rowan", state="running")
                assert not any(w["threadId"] == "Rowan" for w in call("recover"))
                for source in ("another", "another", "distinct"):
                    call("update", key="first", source=source, messageId="message-Maya", text="Ready")
                assert [m["text"] for m in call("read")["messages"]].count("Ready") == 2
                chat("Maya", "send", "#home", "@Rowan second pass", "--reply-to", topic["root"])
                wake = next(d for d in call("inbox") if d["threadId"] == "Rowan")
                assert wake["direct"]
                call("ack", delivery=wake["delivery"], status="wake")
                call("state", key="peer-" + wake["delivery"], messageId=wake["delivery"], state="completed")
                chat("Maya", "send", "#home", "@Rowan third pass", "--reply-to", topic["root"])
                assert not any(d["threadId"] == "Rowan" for d in call("inbox"))
                call("stop", root=topic["root"])
                assert not call("inbox")
            else:
                assert not call("inbox")
                other = call("post", key="unrelated", text="Another task", workers=workers)
                expect_notification()
                assert call("recall", roots=[topic["root"]], text="cart boundary") and not call(
                    "recall", roots=[other["root"]], text="cart boundary")
                for i in range(1002):
                    call("post", key="msg-" + str(i), text="Test " + str(i), workers=[])
                chat("Rowan", "send", "#home", "Late reply", "--reply-to", data["messages"][1]["id"])
                snapshot = call("read")
                assert snapshot["messages"][-1]["root"] == topic["root"]
                assert any(t["root"] == topic["root"] for t in snapshot["tasks"])
                assert other["root"] != topic["root"]
                first = call("read", limit=20)
                assert first["more"] and len({m["root"] for m in first["messages"]}) == 20
                assert first["messages"][0]["id"] == topic["root"]
                assert call("read", query="Test 0", limit=20)["messages"][0]["text"] == "Test 0"
                assert call("read", revision=first["revision"]) is None
        finally:
            proc.stdin.close()
            assert proc.wait(timeout=15) == 0
print("PASS SwarmChat broadcast, threaded peer exchange, separate updates, restart and project isolation")
