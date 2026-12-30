"""Local SwarmChat host. The only GUI transport is a private pipe owned by Relay.app."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import uuid
import sys
import threading

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from swarmchat import api, config, server
from swarmchat.client import Client
from swarmchat.store import read_json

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
        self.db = sqlite3.connect(self.folder / "board.sqlite", isolation_level=None)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS tasks(key TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS receipts(msg TEXT, member TEXT, PRIMARY KEY(msg, member));
            CREATE TABLE IF NOT EXISTS outbox(source TEXT PRIMARY KEY, after INTEGER, msg TEXT);
            CREATE INDEX IF NOT EXISTS event_source ON outbox(msg);
            CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, thread TEXT UNIQUE, body TEXT);
            CREATE TABLE IF NOT EXISTS cursors(thread TEXT PRIMARY KEY, pos INTEGER,
                stopped INTEGER DEFAULT 0, wakes INTEGER DEFAULT 0, batches INTEGER DEFAULT 0);
        """)
        for key, task in read_json(str(self.folder / "links.json"), {}).items():
            self.db.execute("INSERT OR IGNORE INTO tasks VALUES (?,?)", (key, json.dumps(task)))
        self.links = {k: json.loads(v) for k, v in self.db.execute("SELECT * FROM tasks ORDER BY rowid")}
        self.roster = None
        self.rows = {}
        self.roots = {}
        self.version = 0
        self.exit = threading.Event()
        if "--events" in sys.argv:
            threading.Thread(target=self.events, daemon=True).start()

    def events(self):
        # One coalesced wakeup over the native pipe, never model text or a login.
        feed, seen = self.store.feed, 0
        while not self.exit.is_set():
            with feed.cond:
                feed.cond.wait_for(lambda: feed.count != seen or self.exit.is_set())
                seen = feed.count
            if not self.exit.wait(0.12):
                os.write(2, b".")

    def save(self, task):
        self.db.execute("INSERT INTO tasks VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
                        (task["key"], json.dumps(task)))
        self.links[task["key"]] = task

    def latest(self):
        current = {}
        for task in self.links.values():
            for worker in task["workers"]:
                current[worker["threadId"]] = (task, worker)
        return current

    def close(self):
        self.exit.set()
        with self.store.feed.cond:
            self.store.feed.cond.notify_all()
        self.db.close()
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

    def collect(self):
        # The pinned upstream Feed wakes the host. Use the persisted chat sequence
        # on startup and after a gap, including edits and replies to old messages.
        chat = self.chat
        with chat.lock:
            if self.version == chat.seq:
                return
            changed = set()
            for event in chat.read(range(self.version + 1, chat.seq + 1)):
                if event["kind"] == "message":
                    changed.add(event["seq"])
                elif event["kind"] in ("edit", "react", "delete"):
                    changed.add(event["target"])
            for event in chat.read(sorted(changed)):
                m = chat.view(event)
                parent = m.get("reply_to")
                root = self.roots.get(parent, parent) or m["id"]
                self.roots[m["id"]] = root
                self.rows[m["id"]] = {
                    "id": m["id"], "root": root, "parent": parent,
                    "author": self.store.display(m["from"]), "text": m["text"],
                    "at": m["at"], "human": m["from"] == HUMAN,
                    "seq": m["seq"], "mentions": m.get("mentions", []),
                    "seen": [self.store.display(u) for u in m.get("reactions", {}).get("👀", [])]}
            self.version = chat.seq

    def snapshot(self, req):
        self.collect()
        revision = f"{self.store.feed.id}/{self.version}/{self.db.total_changes}/" + str(
            self.db.execute("PRAGMA data_version").fetchone()[0])
        if req.get("revision") == revision:
            return None
        rows = list(self.rows.values())
        # Page by topic, never by an unrelated slice of the task list.
        limit = req.get("limit")
        more = False
        if limit:
            query = req.get("query", "").casefold()
            roots = list(dict.fromkeys(m["root"] for m in reversed(rows)
                                      if query in (m["author"] + " " + m["text"]).casefold()))
            more = len(roots) > limit
            visible = set(roots[:limit]) | set(req.get("include", []))
            if req.get("notifications"):
                visible.update(m["root"] for m in rows if HUMAN in m["mentions"])
            rows = [m for m in rows if m["root"] in visible]
        seen = {}
        for msg, member in self.db.execute("SELECT * FROM receipts"):
            if msg in self.rows and self.rows[msg]["author"].lower() == member:
                continue
            seen.setdefault(msg, []).append(self.store.display(member))
        return {"messages": [dict(m, seen=sorted(set(m["seen"] + seen.get(m["id"], [])))) for m in rows],
                "tasks": [dict(t, workers=[{k: v for k, v in w.items() if k != "sent"}
                          for w in t["workers"]]) for t in self.links.values() if t["workers"]],
                "revision": revision, "more": more,
                "mentions": [m["id"] for m in self.rows.values() if HUMAN in m["mentions"]]}

    def publish(self, source, name, text, parent, match_after=None):
        # SwarmChat and SQLite have separate commits. A restart between them
        # reconciles the already appended line before attempting a second send.
        self.db.execute("INSERT OR IGNORE INTO outbox VALUES (?,?,NULL)", (source, self.chat.seq))
        after, msg = self.db.execute("SELECT after,msg FROM outbox WHERE source=?", (source,)).fetchone()
        if not msg:
            self.collect()
            floor = after if match_after is None else min(after, match_after)
            for row in reversed(self.rows.values()):
                if row["seq"] <= floor:
                    break
                if (row["author"].lower() == self.store.display(name).lower() and
                    row["text"].strip() == text.strip() and row["parent"] == parent and
                    not self.db.execute("SELECT 1 FROM outbox WHERE msg=?", (row["id"],)).fetchone()):
                    msg = row["id"]
                    break
            if not msg:
                # Pausing a member prevents new assignments. Drain the final
                # output of an existing assignment under its original identity.
                paused = name not in self.chat.members
                if paused:
                    self.store.change_members(HUMAN, self.chat, add=[name])
                try:
                    msg = api.send(self.store, name, {"chat": "#home", "text": text,
                                                      "reply_to": parent})["message"]["id"]
                finally:
                    if paused:
                        self.store.change_members(HUMAN, self.chat, remove=[name])
            self.db.execute("UPDATE outbox SET msg=? WHERE source=?", (msg, source))
        self.collect()
        return self.rows[msg]

    def inbox(self):
        self.collect()
        result = []
        latest = self.latest()
        # Cursors belong to a T3 thread, so a second topic in the same repo
        # cannot steer the wrong run. Existing Build 11 tasks start dormant.
        for thread, pos, stopped, wakes, batches in self.db.execute("SELECT * FROM cursors"):
            task, w = latest[thread]
            if stopped or w["name"] not in self.roster or w.get("state") in (
                    "stopped", "cancelled", "interrupted", "failed", "rolled_back"):
                continue
            pending = self.db.execute("SELECT body FROM inbox WHERE thread=?", (thread,)).fetchone()
            if pending:
                result.append(json.loads(pending[0]))
                continue
            if pos >= self.version or batches >= 12:
                continue
            member = w["name"].lower()
            events = []
            for row in reversed(self.rows.values()):
                if row["seq"] <= pos:
                    break
                if (row["root"] == task["root"] and not row["human"] and
                        row["author"].lower() != member and row["text"].strip()):
                    events.append(row)
            events.reverse()
            # Only explicit peer requests may resume an idle worker. Mirrored
            # model output cannot recursively wake the entire team.
            direct = any(member in m["mentions"] and not self.db.execute(
                "SELECT 1 FROM outbox WHERE msg=?", (m["id"],)).fetchone() for m in events)
            idle = w.get("state") == "completed"
            if not events or (idle and (not direct or wakes >= 1)):
                self.db.execute("UPDATE cursors SET pos=? WHERE thread=?", (self.version, thread))
                continue
            batch = events[:6]
            direct = any(member in m["mentions"] and not self.db.execute(
                "SELECT 1 FROM outbox WHERE msg=?", (m["id"],)).fetchone() for m in batch)
            if idle and not direct:
                batch = [next(m for m in events if member in m["mentions"] and not self.db.execute(
                    "SELECT 1 FROM outbox WHERE msg=?", (m["id"],)).fetchone())]
                direct = True
            notice = {"delivery": str(uuid.uuid4()), "key": task["key"], "root": task["root"],
                      "threadId": thread, "messageId": w.get("ownerMessageId", w["messageId"]), "name": w["name"],
                      "direct": direct and wakes < 1, "pos": batch[-1]["seq"],
                      "text": "\n".join(f'@{m["author"]} ({m["id"]}): {m["text"][:2000]}' for m in batch)}
            self.db.execute("INSERT INTO inbox VALUES (?,?,?)", (notice["delivery"], thread, json.dumps(notice)))
            result.append(notice)
        return result

    def acknowledge(self, req):
        entry = self.db.execute("SELECT body FROM inbox WHERE id=?", (req["delivery"],)).fetchone()
        if not entry:
            return False
        d = json.loads(entry[0])
        wake = req["status"] == "wake"
        self.db.execute("BEGIN")
        try:
            self.db.execute("UPDATE cursors SET pos=?, batches=batches+1, wakes=wakes+? WHERE thread=?",
                            (d["pos"], int(wake), d["threadId"]))
            self.db.execute("DELETE FROM inbox WHERE id=?", (d["delivery"],))
            if wake:
                task = self.links[d["key"]]
                worker = next(w for w in task["workers"] if w["threadId"] == d["threadId"])
                self.save(dict(task, key="peer-" + d["delivery"], workers=[
                    dict(worker, messageId=d["delivery"], ownerMessageId=d["delivery"], state="running", sent=[])]))
            self.db.execute("COMMIT")
        except Exception:
            self.db.execute("ROLLBACK")
            raise
        return True

    def handle(self, req):
        self.sync(req["agents"])
        op = req["op"]
        if op in ("review", "apply", "undo"):
            from integration import review
            if not any(t["root"] == req["root"] for t in self.links.values()):
                raise ValueError("Unknown topic")
            return review(self.db, req)
        if op == "read":
            return self.snapshot(req)
        if op == "recall":
            self.collect()
            roots = set(req["roots"])
            words = set(re.findall(r"\w{4,}", req["text"].casefold()))
            matches = []
            for message in self.rows.values():
                if message["root"] not in roots:
                    continue
                terms = set(re.findall(r"\w{4,}", message["text"].casefold()))
                score = len(words & terms)
                if score:
                    matches.append((score, message["seq"], f'@{message["author"]}: {message["text"][:800]}'))
            return "\n".join(row[2] for row in sorted(matches, reverse=True)[:3])
        if op == "recover":
            return [dict(w, key=t["key"], at=t["at"]) for t in self.links.values()
                    for w in t["workers"] if w.get("state") in ("starting", "running", "stopping")]
        if op == "inbox":
            return self.inbox()
        if op == "ack":
            return self.acknowledge(req)
        if op == "check":
            return bool(self.db.execute("SELECT 1 FROM inbox JOIN cursors USING(thread) WHERE id=? AND NOT stopped",
                                        (req["delivery"],)).fetchone())
        if op == "stop":
            for thread, (task, worker) in self.latest().items():
                if task["root"] != req.get("root", task["root"]) or thread != req.get("threadId", thread):
                    continue
                self.db.execute("UPDATE cursors SET stopped=1 WHERE thread=?", (thread,))
                self.db.execute("DELETE FROM inbox WHERE thread=?", (thread,))
                if worker.get("state") not in ("completed", "failed", "interrupted", "cancelled"):
                    worker["state"] = "stopping"
                    self.save(task)
            return True
        if op == "post":
            root = req.get("root")
            task = self.links.get(req["key"])
            if not task:
                workers = req["workers"]
                if any(w["name"] not in self.roster for w in workers):
                    raise ValueError("Unavailable agent")
                parent = req.get("parent") or root
                self.collect()
                if parent and self.roots.get(parent) != root:
                    raise ValueError("Wrong topic")
                post = self.publish("post/" + req["key"], HUMAN, req["text"], parent)
                task = {"id": post["id"], "root": post["root"], "workers": workers,
                        "at": post["at"], "key": req["key"]}
                self.db.execute("BEGIN")
                try:
                    self.save(task)
                    for w in workers:
                        self.db.execute("DELETE FROM inbox WHERE thread=?", (w["threadId"],))
                        self.db.execute("INSERT OR REPLACE INTO cursors(thread,pos) VALUES (?,?)",
                                        (w["threadId"], post["seq"]))
                    self.db.execute("COMMIT")
                except Exception:
                    self.db.execute("ROLLBACK")
                    self.links.pop(task["key"], None)
                    raise
            return {"root": task["root"], "id": task["id"], "folder": self.folder.name}
        if op not in ("update", "state"):
            raise ValueError("Unknown request")
        task = self.links[req["key"]]
        worker = next(w for w in task["workers"] if w["messageId"] == req["messageId"])
        if op == "update":
            sent = worker.setdefault("sent", [])
            if req["source"] not in sent and req["text"].strip():
                self.publish("model/" + req["source"], worker["name"].lower(), req["text"],
                             task["root"], int(task["id"].split(":")[1]))
                sent.append(req["source"])
        else:
            if req["state"] != "running" or worker.get("state") in (None, "starting"):
                if req.get("ownerMessageId"):
                    worker["ownerMessageId"] = req["ownerMessageId"]
                    self.db.execute("DELETE FROM inbox WHERE thread=?", (worker["threadId"],))
                worker["state"] = req["state"]
        self.save(task)
        return True


class HomeClient(Client):
    def read(self, *args, **kwargs):
        result = super().read(*args, **kwargs)
        directory = Path(os.environ["SWARMCHAT_CONFIG_DIR"])
        if not kwargs.get("peek") and result.get("messages"):
            db = sqlite3.connect(directory.parent / "board.sqlite")
            try:
                if sys.argv[2:3] == ["home"]:
                    read = {m[0] for m in db.execute("SELECT msg FROM receipts WHERE member=?", (directory.name,))}
                    result["messages"] = [m for m in result["messages"] if m["id"] not in read]
                with db:
                    db.executemany("INSERT OR IGNORE INTO receipts VALUES (?,?)",
                                   [(m["id"], directory.name) for m in result["messages"] ])
            finally:
                db.close()
        return result


def main():
    os.umask(0o077)
    if sys.argv[1:3] == ["cli", "home"] and len(sys.argv) == 4:
        from swarmchat.cli import clean
        rows = HomeClient().read(thread=sys.argv[3])["messages"]
        if not rows:
            print("No new messages. Use read --thread for full history.")
        for row in rows:
            print(row["id"], "@" + clean(row["from_name"]), clean(row["text"]), flush=True)
        return 0
    if sys.argv[1:] and sys.argv[1] == "cli":
        from swarmchat import cli
        cli.Client = HomeClient
        return cli.main(sys.argv[2:])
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
