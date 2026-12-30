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
import time

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from swarmchat import api, config, server
from swarmchat.client import Client
from swarmchat.store import read_json

HUMAN = "relay.user"
INACTIVE = {"stopped", "cancelled", "interrupted", "failed", "rolled_back"}
TERMINAL = INACTIVE | {"completed"}
PLAN = "Team plan\n"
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
            CREATE TABLE IF NOT EXISTS seats(thread TEXT PRIMARY KEY, root TEXT, post TEXT, member TEXT,
                UNIQUE(root,member));
            CREATE INDEX IF NOT EXISTS seat_assignment ON seats(post);
            CREATE TABLE IF NOT EXISTS teams(post TEXT PRIMARY KEY, lead TEXT, plan TEXT, reviewed INTEGER DEFAULT 0);
            CREATE TABLE IF NOT EXISTS directs(msg TEXT PRIMARY KEY, post TEXT, sender TEXT, recipient TEXT,
                notified INTEGER DEFAULT 0);
            CREATE INDEX IF NOT EXISTS unread_direct ON directs(post,recipient,notified);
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
        counts = dict(self.db.execute("SELECT post,COUNT(*) FROM directs GROUP BY post"))
        return {"messages": [dict(m, seen=sorted(set(m["seen"] + seen.get(m["id"], [])))) for m in rows],
                "tasks": [dict(t, directCount=counts.get(t["id"], 0) if not t["key"].startswith("peer-") else 0,
                          workers=[{k: v for k, v in w.items() if k != "sent"}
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
        by_post = {}
        for task, worker in latest.values():
            by_post.setdefault(task["id"], {})[worker["name"]] = worker
        cursors = list(self.db.execute("SELECT * FROM cursors"))
        # Explicit DMs take priority over public progress. Only send a pointer
        # through T3. Reading the message itself needs the recipient's login.
        for thread, pos, stopped, wakes, batches in cursors:
            task, w = latest[thread]
            if stopped or w["name"] not in self.roster or w.get("state") in INACTIVE or w.get("state") == "stopping":
                continue
            pending = self.db.execute("SELECT body FROM inbox WHERE thread=?", (thread,)).fetchone()
            if pending:
                result.append(json.loads(pending[0]))
                continue
            if batches >= 12:
                continue
            member = w["name"].lower()
            idle = w.get("state") == "completed"
            notice = {"key": task["key"], "root": task["root"], "threadId": thread,
                      "messageId": w.get("ownerMessageId", w["messageId"]), "name": w["name"], "pos": pos}
            direct = self.db.execute("""
                SELECT msg,sender FROM directs d WHERE post=? AND recipient=? AND NOT notified
                AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.msg=d.msg AND r.member=d.recipient)
                ORDER BY rowid LIMIT 6
            """, (task["id"], member)).fetchall() if task.get("lead") else []
            if direct and (not idle or not wakes):
                senders = ", ".join(sorted({"@" + self.store.display(sender) for _, sender in direct}))
                notice.update(dms=[msg for msg, _ in direct], direct=not wakes,
                              text=f"SwarmChat DM from {senders}. Run your home {task['root']} command now. "
                              f"Reply via dm {task['id']} NAME 'message'. Do not quote DMs on Home.")
            elif pos < self.version:
                self.public_notice(notice, task, member, pos, idle, wakes)
            if "text" in notice:
                result.append(self.queue(notice))

        # Check after every mailbox has been populated. Wait for the actual
        # workers, including their DM follow-ups. A review is a single separate
        # allowance and cannot recursively schedule another review.
        busy = {d["root"] for d in result}
        for thread, _, stopped, _, _ in cursors:
            task, w = latest[thread]
            if (not task.get("lead") or w["name"] != task["lead"] or w["name"] not in self.roster or
                    stopped or task["root"] in busy or w.get("state") != "completed"):
                continue
            post = task["id"]
            group = by_post[post]
            if len(group) < 2 or any(p.get("state") not in TERMINAL for p in group.values()):
                continue
            original = self.links[task.get("assignment", task["key"])]
            if len(original["workers"]) != len(group):
                continue
            if not self.db.execute("SELECT 1 FROM teams WHERE post=? AND plan IS NOT NULL AND NOT reviewed",
                                   (post,)).fetchone():
                continue
            summary = ", ".join(f"{n} ({p['state']})" for n, p in group.items() if n != w["name"])
            result.append(self.queue({
                "key": task["key"], "root": task["root"], "threadId": thread, "name": w["name"],
                "messageId": w.get("ownerMessageId", w["messageId"]), "pos": self.version, "direct": True,
                "review": post, "text": f"Lead review for {post}. Worker turns ended: {summary}. "
                f"Read the whole discussion with read --thread {task['root']} and check your DMs. "
                "Verify reported commits and checks where possible. Give Karan one concise Home summary "
                "of results, risks and unresolved work. Distinguish reported results from verified ones. "
                "Do not delegate again, merge or push."}))
        return result

    def queue(self, notice):
        notice["delivery"] = str(uuid.uuid4())
        self.db.execute("INSERT INTO inbox VALUES (?,?,?)",
                        (notice["delivery"], notice["threadId"], json.dumps(notice)))
        return notice

    def public_notice(self, notice, task, member, pos, idle, wakes):
        events = []
        for row in reversed(self.rows.values()):
            if row["seq"] <= pos:
                break
            if (row["root"] == task["root"] and row["author"].lower() != member and row["text"].strip()):
                events.append(row)
        events.reverse()

        def explicit(m):
            if m["human"] or member not in m["mentions"]:
                return False
            return not self.db.execute("""
                SELECT 1 FROM outbox WHERE msg=?
                UNION ALL SELECT 1 FROM receipts WHERE msg=? AND member=?
                UNION ALL SELECT 1 FROM teams WHERE plan=?
            """, (m["id"], m["id"], member, m["id"])).fetchone()

        # A human comment can inform a running session but never starts a new turn.
        # Nor can automatically mirrored model output recursively wake the team.
        if idle:
            events = [] if wakes else [m for m in events if explicit(m)]
        if not events:
            self.db.execute("UPDATE cursors SET pos=? WHERE thread=?", (self.version, notice["threadId"]))
            return
        batch = events[:6]
        notice.update(direct=not wakes and any(explicit(m) for m in batch), pos=batch[-1]["seq"],
                      text="\n".join(f'@{m["author"]} ({m["id"]}): {m["text"][:2000]}' for m in batch))

    def acknowledge(self, req):
        entry = self.db.execute("SELECT body FROM inbox WHERE id=?", (req["delivery"],)).fetchone()
        if not entry:
            return False
        d = json.loads(entry[0])
        wake = req["status"] == "wake"
        self.db.execute("BEGIN")
        try:
            if d.get("review"):
                self.db.execute("UPDATE teams SET reviewed=1 WHERE post=?", (d["review"],))
            else:
                self.db.execute("UPDATE cursors SET pos=?, batches=batches+1, wakes=wakes+? WHERE thread=?",
                                (d["pos"], int(wake), d["threadId"]))
            self.db.executemany("UPDATE directs SET notified=1 WHERE msg=?", [(m,) for m in d.get("dms", [])])
            self.db.execute("DELETE FROM inbox WHERE id=?", (d["delivery"],))
            if wake:
                task = self.links[d["key"]]
                worker = next(w for w in task["workers"] if w["threadId"] == d["threadId"])
                self.save(dict(task, key="peer-" + d["delivery"], private=bool(d.get("dms")),
                               assignment=task.get("assignment", task["key"]), workers=[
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
            pending = self.db.execute("SELECT body FROM inbox JOIN cursors USING(thread) WHERE id=? AND NOT stopped",
                                      (req["delivery"],)).fetchone()
            if not pending:
                return False
            notice = json.loads(pending[0])
            if notice["name"] not in self.roster:
                return False
            # A worker might have checked the CLI while a steer was waiting on
            # tool approval. Avoid spending a follow-up turn on already read DMs.
            if notice.get("dms") and all(self.db.execute(
                    "SELECT 1 FROM receipts WHERE msg=? AND member=?",
                    (msg, notice["name"].lower())).fetchone() for msg in notice["dms"]):
                self.db.execute("DELETE FROM inbox WHERE id=?", (req["delivery"],))
                return False
            return True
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
                lead = req.get("lead")
                if lead and (len(workers) < 2 or lead not in [w["name"] for w in workers] or
                             len({w["name"] for w in workers}) != len(workers)):
                    raise ValueError("Invalid team lead")
                parent = req.get("parent") or root
                self.collect()
                if parent and self.roots.get(parent) != root:
                    raise ValueError("Wrong topic")
                post = self.publish("post/" + req["key"], HUMAN, req["text"], parent)
                task = {"id": post["id"], "root": post["root"], "workers": workers,
                        "at": post["at"], "key": req["key"]}
                self.db.execute("BEGIN")
                try:
                    if lead:
                        task["lead"] = lead
                        self.db.execute("INSERT INTO teams(post,lead) VALUES (?,?)", (post["id"], lead.lower()))
                    self.save(task)
                    for w in workers:
                        # Keep separate assignments for the same pair working in different Home topics.
                        self.db.execute("INSERT OR REPLACE INTO seats VALUES (?,?,?,?)",
                                        (w["threadId"], post["root"], post["id"], w["name"].lower()))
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
            if not task.get("private") and req["source"] not in sent and req["text"].strip():
                self.publish("model/" + req["source"], worker["name"].lower(), req["text"],
                             task["root"], int(task["id"].split(":")[1]))
                sent.append(req["source"])
        else:
            if req["state"] != "running" or worker.get("state") in (None, "starting"):
                if req.get("ownerMessageId"):
                    worker["ownerMessageId"] = req["ownerMessageId"]
                    self.db.execute("DELETE FROM inbox WHERE thread=?", (worker["threadId"],))
                worker["state"] = req["state"]
                # A steered task shares its original provider run. Completion
                # of that run is the only terminal event T3 will send.
                if req["state"] == "steered":
                    owner = next((w for t in reversed(self.links.values()) for w in t["workers"]
                                  if w["messageId"] == worker["ownerMessageId"]
                                  and w["threadId"] == worker["threadId"]), None)
                    if owner and owner.get("state") in TERMINAL:
                        worker["state"] = owner["state"]
                elif req["state"] in TERMINAL:
                    current, peer = self.latest()[worker["threadId"]]
                    if peer.get("ownerMessageId") == worker["messageId"] and current is not task:
                        peer["state"] = req["state"]
                        self.save(current)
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


def room_command(args):
    """Task-aware wrappers. SwarmChat owns every message, including private bodies.
    The local journal only maps its IDs to a Home assignment and T3 recipient.
    """
    from swarmchat.cli import clean
    from swarmchat.client import ClientError
    directory = Path(os.environ["SWARMCHAT_CONFIG_DIR"])
    member = directory.name
    client = HomeClient()
    db = sqlite3.connect(directory.parent / "board.sqlite")
    action, post, *rest = args
    try:
        if action != "home":
            deadline = time.monotonic() + 120
            while True:
                seats = dict(db.execute("""
                    SELECT member,root FROM seats JOIN cursors USING(thread) WHERE post=? AND NOT stopped
                """, (post,)))
                team = db.execute("SELECT lead,plan FROM teams WHERE post=?", (post,)).fetchone()
                if not team or member not in seats:
                    raise ValueError("This assignment is unavailable or stopped.")
                lead, plan = team
                if action != "brief" or plan:
                    break
                if lead not in seats or time.monotonic() >= deadline:
                    raise ValueError("No lead plan. Stop and report the blocker on Home.")
                time.sleep(0.5)
            if action == "plan":
                if member != lead or not rest[0].strip():
                    raise ValueError("Only the lead can post a non-empty plan.")
                if not plan:
                    result = client.send(chat="#home", text=PLAN + rest[0], reply_to=post)
                    plan = result["message"]["id"]
                    with db:
                        db.execute("UPDATE teams SET plan=? WHERE post=?", (plan, post))
                print("Team plan on Home:", plan)
                return 0
            if action == "dm":
                recipient, text = rest
                recipient = recipient.removeprefix("@").lower()
                if recipient == member or recipient not in seats:
                    raise ValueError("Address a different participant in this assignment.")
                result = client.send(chat=recipient, text=text)
                msg = result["message"]["id"]
                with db:
                    db.execute("INSERT INTO directs(msg,post,sender,recipient) VALUES (?,?,?,?)",
                               (msg, post, member, recipient))
                print("Sent", msg, "to", recipient)
                return 0
            # Always include the original request and plan on a retry. A prior
            # read by this agent, e.g. in the same thread, must not hide them.
            root = seats[member]
        else:
            root = post
        rows = client.read(thread=root)["messages"]
        if action == "brief" and not any(
                m["id"] == plan and m["from"] == lead and m.get("reply_to") == post
                and m["text"].startswith(PLAN) for m in rows):
            raise ValueError("Cannot verify the lead's plan on Home. Do not edit.")
        for row in rows:
            print(row["id"], "@" + clean(row["from_name"]), clean(row["text"]), flush=True)
        unread = list(db.execute("""
            SELECT d.msg FROM directs d JOIN seats s ON s.post=d.post AND s.member=d.recipient
            WHERE s.root=? AND s.member=?
            AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.member=s.member AND r.msg=d.msg)
            ORDER BY d.rowid
        """, (root, member)))
        for (msg,) in unread:
            for row in client.read(id=msg)["messages"]:
                print("DM", msg, "@" + clean(row["from_name"]), clean(row["text"]), flush=True)
        if not rows and not unread:
            print("No new messages. Use read --thread for full history.")
        return 0
    except (ValueError, ClientError) as exc:
        print(clean(str(exc)), file=sys.stderr)
        return 1
    finally:
        db.close()
        client.close()


def main():
    os.umask(0o077)
    if sys.argv[1:2] == ["cli"] and len(sys.argv) >= 3 and sys.argv[2] in ("home", "plan", "brief", "dm"):
        if len(sys.argv) != {"home": 4, "plan": 5, "brief": 4, "dm": 6}[sys.argv[2]]:
            sys.exit("Usage: home ROOT | plan POST TEXT | brief POST | dm POST NAME TEXT")
        return room_command(sys.argv[2:])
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
