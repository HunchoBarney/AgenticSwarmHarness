"""Local SwarmChat host. The only GUI transport is a private pipe owned by Relay.app."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import sys
import threading

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from swarmchat import api, config, server
from swarmchat.client import Client
from swarmchat.store import write_json, read_json

HUMAN = "relay.user"
BASE = Path.home() / "Library/Application Support/Relay/SwarmChat"


class Home:
    def __init__(self, repo):
        key = hashlib.sha256(repo.encode()).hexdigest()[:32]
        self.folder = BASE / key
        self.folder.mkdir(parents=True, exist_ok=True)
        self.http, self.store = server.make_server({
            **config.DEFAULTS, "data": str(self.folder / "data"), "port": 0,
            "fsync": True, "max_text": 1_000_000,
        })
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        if HUMAN not in self.store.users:
            self.store.add_user(HUMAN, "Karan")
        self.chat = next((c for c in self.store.chats.values() if c.name == "home"), None)
        if self.chat is None:
            self.chat = self.store.create_channel(HUMAN, "home")
        self.index = str(self.folder / "links.json")
        self.links = read_json(self.index, {})
        self.roster = None

    def close(self):
        self.http.shutdown()
        self.http.server_close()
        self.store.close()

    def sync(self, names):
        if self.roster == names:
            return
        ids = set()
        for name in names:
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,23}", name):
                raise ValueError("Invalid member")
            handle = name.lower()
            if handle in ("home", "karan"):
                raise ValueError("Reserved member")
            ids.add(handle)
            directory = self.folder / handle
            directory.mkdir(mode=0o700, exist_ok=True)
            token = directory / "token"
            if handle not in self.store.users:
                token.write_text(self.store.add_user(handle, name))
            elif not token.is_file():
                token.write_text(self.store.rotate_token(handle))
            # Each CLI uses its own official SwarmChat login directory. No token
            # appears in the model prompt, WebKit, a command argument or Git.
            (directory / "config.json").write_text(json.dumps({"server": self.http.url}))
            path = directory / "swarmchat"
            command = shlex.join([sys.executable, "-I", "-B", str(ROOT / "swarm.py"), "cli"])
            path.write_text('#!/bin/sh\nunset SWARMCHAT_TOKEN SWARMCHAT_SERVER\n'
                            'export SWARMCHAT_CONFIG_DIR="$(dirname "$0")"\nexec ' + command + ' "$@"\n')
            path.chmod(0o700)
        existing = set(self.chat.members) - {HUMAN}
        if ids - existing:
            self.store.change_members(HUMAN, self.chat, add=sorted(ids-existing))
        if existing - ids:
            self.store.change_members(HUMAN, self.chat, remove=sorted(existing-ids))
        self.roster = list(names)

    def save(self):
        write_json(self.index, self.links, 0o600, durable=True)

    def channel(self):
        # A read never acknowledges another member's messages.
        return api.read(self.store, HUMAN, {"chat": "#home", "last": 300, "peek": True})["messages"]

    def snapshot(self):
        messages = self.channel()
        # Native CLI posts can answer a reply as well as the first post.
        roots = {}
        rows = []
        for m in messages:
            parent = m.get("reply_to")
            root = roots.get(parent, parent) or m["id"]
            roots[m["id"]] = root
            rows.append({"id": m["id"], "root": root, "author": m["from_name"],
                         "text": m["text"], "at": m["at"], "human": m["from"] == HUMAN,
                         "seen": [self.store.display(u) for u in m.get("reactions", {}).get("👀", [])]})
        return {"messages": rows, "tasks": list(self.links.values())[-300:]}

    def handle(self, req):
        self.sync(req["agents"])
        op = req["op"]
        if op == "read":
            return self.snapshot()
        if op == "post":
            root = req.get("root")
            task = self.links.get(req["key"])
            if not task:
                workers = req["workers"]
                members = {name.lower() for name in self.roster}
                if any(w["name"].lower() not in members for w in workers):
                    raise ValueError("Unavailable agent")
                post = api.send(self.store, HUMAN, {"chat": "#home", "text": req["text"],
                                                   "reply_to": root})["message"]
                task = {"id": post["id"], "root": root or post["id"], "workers": workers,
                        "at": post["at"], "key": req["key"]}
                self.links[req["key"]] = task
                self.save()
            return {"root": task["root"], "id": task["id"], "folder": self.folder.name}
        if op not in ("update", "state"):
            raise ValueError("Unknown request")
        task = self.links[req["key"]]
        worker = next(w for w in task["workers"] if w["messageId"] == req["messageId"])
        if op == "update":
            # Never edit an earlier event. Replay after a reload is idempotent.
            sent = worker.setdefault("sent", [])
            if req["source"] not in sent:
                if req["text"].strip() and worker["name"].lower() in self.chat.members:
                    api.send(self.store, worker["name"].lower(), {"chat": "#home",
                             "text": req["text"], "reply_to": task["root"]})
                sent.append(req["source"])
        else:
            worker["state"] = req["state"]
        self.save()
        return True


def main():
    os.umask(0o077)
    if sys.argv[1:3] == ["cli", "home"] and len(sys.argv) == 4:
        # Upstream thread reads intentionally leave channel-wide read cursors
        # untouched. Acknowledge only the messages this client actually fetched.
        from swarmchat.cli import clean
        client = Client()
        rows = client.read(thread=sys.argv[3])["messages"]
        me = Path(os.environ["SWARMCHAT_CONFIG_DIR"]).name
        for row in rows:
            print(row["id"], "@" + clean(row["from_name"]), clean(row["text"]), flush=True)
        for row in rows:
            if row["from"] != me and me not in row.get("reactions", {}).get("👀", []):
                client.call("react", {"id": row["id"], "emoji": "👀"})
        return 0
    if sys.argv[1:] and sys.argv[1] == "cli":
        from swarmchat.cli import main as cli
        return cli(sys.argv[2:])
    rooms = {}
    try:
        for line in sys.stdin:
            try:
                req = json.loads(line)
                key = req["repo"]
                if not key:
                    raise ValueError("No repository")
                if key not in rooms:
                    rooms[key] = Home(key)
                response = {"value": rooms[key].handle(req)}
            except Exception as exc:
                print("SwarmChat:", type(exc).__name__, file=sys.stderr)
                response = {"error": "SwarmChat could not access this board."}
            print(json.dumps(response, ensure_ascii=True), flush=True)
    finally:
        for room in rooms.values():
            room.close()


if __name__ == "__main__":
    sys.exit(main())
