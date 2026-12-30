"""Exercise the real SwarmChat server and two independent authenticated clients."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

host = Path(sys.argv[1]).resolve()
members = ["Maya", "Rowan", "Pixel", "Scout", "Ethan", "Ember", "Atlas", "Nora"]
workers = [{"name": n, "threadId": n, "messageId": "message-" + n} for n in members]

with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home)
    for round_number in (1, 2):
        proc = subprocess.Popen([sys.executable, "-I", "-B", str(host)], text=True,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
        def call(op, **data):
            payload = {"repo": "A", "agents": members, "op": op, **data}
            print(json.dumps(payload), file=proc.stdin, flush=True)
            return json.loads(proc.stdout.readline())["value"]

        try:
            topic = call("post", key="first", text="Test case", workers=workers)
            def chat(name, *args):
                path = (Path(home) / "Library/Application Support/Relay/SwarmChat"
                        / topic["folder"] / name.lower() / "swarmchat")
                return subprocess.check_output([str(path), *args], env=env, text=True)
            for member in members:
                assert "Test case" in chat(member, "home", topic["root"])
            if round_number == 1:
                chat("Maya", "send", "#home", "I will take search @Rowan", "--reply-to", topic["root"])
                assert "take search" in chat("Rowan", "home", topic["root"])
                chat("Rowan", "send", "#home", "I will test search", "--reply-to", topic["root"])
                assert "test search" in chat("Maya", "home", topic["root"])
            for key in ("first update", "next update", "next update"):
                call("update", key="first", source=key, messageId="message-Maya", text=key)
            data = call("read")
            assert [m["author"] for m in data["messages"]] == ["Karan", "Maya", "Rowan", "Maya", "Maya"]
            assert set(data["messages"][0]["seen"]) == set(members)
            assert "Rowan" in data["messages"][1]["seen"]
            assert "Maya" in data["messages"][2]["seen"]
            assert len(set(m["root"] for m in data["messages"])) == 1
            assert not call("read", repo="B")["messages"]
        finally:
            proc.stdin.close()
            assert proc.wait(timeout=15) == 0
print("PASS SwarmChat broadcast, threaded peer exchange, separate updates, restart and project isolation")
