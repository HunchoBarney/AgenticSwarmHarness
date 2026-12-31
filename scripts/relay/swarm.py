"""Local SwarmChat host. The only GUI transport is a private pipe owned by Relay.app."""

import hashlib
import json
import os
import re
import shlex
import sqlite3
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import operations as ops
from swarmchat import api, config, server
from swarmchat.client import Client, ClientError
from swarmchat.store import read_json

HUMAN = "relay.user"
INACTIVE = {"stopped", "cancelled", "interrupted", "failed", "rolled_back", "blocked", "never_started"}
TERMINAL = INACTIVE | {"completed"}
BUSY = {"running", "starting", "stopping", "steered"}
WAITS = {"no_provider", "no_model", "permission", "missing_checkout"}
READ_ERRORS = {"read_denied", "read_unreachable", "read_unconfirmed"}
PLAN = "Team plan\n"
BASE = Path.home() / "Library/Application Support/Relay/SwarmChat"


def matching(db, sql, values, params=()):
    # Respect SQLite's variable limit on older Macs. Each lookup uses an
    # indexed message or assignment ID, including when a topic has many posts.
    values = list(values)
    for i in range(0, len(values), 500):
        batch = values[i:i+500]
        yield from db.execute(sql.format(",".join("?" for _ in batch)), [*batch, *params])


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
        if "at" not in {row[1] for row in self.db.execute("PRAGMA table_info(directs)")}:
            self.db.execute("ALTER TABLE directs ADD COLUMN at TEXT")
        ops.init(self.db)
        self.audit_cache = {}
        self.load()
        self.repair()
        # Only legacy queues lack a frozen dispatch envelope.
        durable = {mid for ids, in self.db.execute("SELECT ids FROM launches") for mid in json.loads(ids)}
        for task in self.links.values():
            for worker in task["workers"]:
                if worker.get("state") == "queued" and worker["messageId"] not in durable:
                    worker["state"] = "stopped"
                    self.stop_seat(worker, task)
                    self.save(task)
        self.roster = None
        self.wake_slots = {}
        self.next_batch=0
        self.next_room=0
        self.rows = {}
        self.roots = {}
        self.topics = {}
        self.mentions = {}
        self.version = 0
        self.exit = threading.Event()
        self.collect()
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

    def load(self):
        self.links = {}
        self.current = {}
        self.assignments = {}
        self.messages = {}
        self.followers = {}
        self.position = {}
        self.pinned = set()
        for data, in self.db.execute("SELECT data FROM tasks ORDER BY rowid"):
            self.index(json.loads(data))

    def index(self, task):
        key = task["key"]
        fresh = key not in self.links
        if fresh:
            self.position[key] = len(self.links)
        self.links[key] = task
        if not task["workers"]:
            return
        self.assignments.setdefault(task["root"], {})[key] = None
        if task.get("goal") or any(w.get("state") != "completed" for w in task["workers"]):
            self.pinned.add(key)
        else:
            self.pinned.discard(key)
        for worker in task["workers"]:
            thread = worker["threadId"]
            message = worker["messageId"]
            self.messages[thread, message] = task, worker
            owner = worker.get("ownerMessageId")
            if owner and owner != message:
                self.followers.setdefault((thread, owner), set()).add(message)
            if fresh or thread not in self.current or self.current[thread][0]["key"] == key:
                self.current[thread] = (task, worker)

    def save(self, task):
        self.db.execute("INSERT INTO tasks VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
                        (task["key"], json.dumps(task)))
        self.index(task)

    def latest(self):
        return self.current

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
                self.topics.setdefault(root, {})[m["id"]] = None
                if HUMAN in m.get("mentions", []):
                    self.mentions[m["id"]] = None
                else:
                    self.mentions.pop(m["id"], None)
                if m["id"] not in self.rows and self.version and m["from"]!=HUMAN:
                    ops.record(self.db,self.store.display(m["from"]),"home",root,detail=m["id"],
                               evidence={"text":ops.digest(m["text"])})
                self.rows[m["id"]] = {
                    "id": m["id"], "root": root, "parent": parent,
                    "author": self.store.display(m["from"]), "text": m["text"],
                    "at": m["at"], "human": m["from"] == HUMAN,
                    "seq": m["seq"], "mentions": m.get("mentions", []),
                    "seen": [self.store.display(u) for u in m.get("reactions", {}).get("👀", [])]}
            self.version = chat.seq

    def activity(self, rows):
        # Only the Agents tab asks for these events. Never copy DM contents,
        # read positions or text from private T3 threads into the graph.
        events = []
        posts = [m["id"] for m in rows]
        transfers = dict(matching(self.db, """
            SELECT o.msg,r.name FROM outbox o JOIN transfers t ON t.id=substr(o.source,7)
            JOIN routes r ON t.destination=r.room
            WHERE o.source LIKE 'share/%' AND t.delivered IS NOT NULL AND o.msg IN ({})
        """, posts[-500:]))
        for msg in rows[-500:]:
            parent = self.rows.get(msg["parent"])
            target = parent["author"] if parent else "home"
            kind = "reply" if parent else "post"
            if msg["id"] in transfers:
                target, kind = "@" + transfers[msg["id"]], "transfer"
            events.append(dict(id=msg["id"], root=msg["root"], at=msg["at"], kind=kind,
                               to=target, **{"from": msg["author"]}))
            for name in sorted(set(msg["mentions"])):
                recipient = self.store.display(name)
                if recipient != msg["author"]:
                    events.append(dict(id=msg["id"] + "/" + name, root=msg["root"], at=msg["at"],
                                       kind="mention", to=recipient, **{"from": msg["author"]}))
        for msg, post, sender, recipient, at in matching(self.db, """
                SELECT msg,post,sender,recipient,at FROM directs
                WHERE post IN ({}) AND at IS NOT NULL ORDER BY rowid DESC LIMIT 500
        """, posts):
            events.append(dict(id=msg, root=self.roots[post], at=at, kind="dm",
                               to=self.store.display(recipient), **{"from": self.store.display(sender)}))
        return sorted(events, key=lambda e: e["at"])[-500:]

    def revision(self, req):
        self.collect()
        policy = (req["agents"], req.get("draining", []), req.get("limits", {}))
        version = self.db.execute("PRAGMA data_version").fetchone()[0]
        return f"{self.store.feed.id}/{self.version}/{self.db.total_changes}/{version}/{ops.digest(json.dumps(policy))}"

    def page(self, req):
        limit = req.get("limit")
        if not limit:
            return list(self.rows.values()), list(self.links.values()), False
        query = req.get("query", "").casefold()
        roots = set()
        more = False
        for row in reversed(self.rows.values()):
            if not query or query in (row["author"] + " " + row["text"]).casefold():
                roots.add(row["root"])
                if len(roots) > limit:
                    roots.remove(row["root"])
                    more = True
                    break
        roots.update(req.get("include", []))
        if req.get("notifications"):
            roots.update(self.roots[msg] for msg in self.mentions)
        rows = [self.rows[msg] for root in roots for msg in self.topics.get(root, ())]
        rows.sort(key=lambda m: m["seq"])
        keys = {key for root in roots for key in self.assignments.get(root, ())}
        if req.get("live"):
            # Scheduling and Overview must also see work outside the feed page.
            keys.update(self.pinned)
        return rows, [self.links[k] for k in sorted(keys, key=self.position.get)], more

    def snapshot(self, req):
        revision = self.revision(req)
        if req.get("revision") == revision:
            return None
        rows, tasks, more = self.page(req)
        seen = {}
        for msg, member in matching(self.db, "SELECT msg,member FROM receipts WHERE msg IN ({})",
                                    (m["id"] for m in rows)):
            if self.rows[msg]["author"].lower() != member:
                seen.setdefault(msg, []).append(self.store.display(member))
        ids = {t["id"] for t in tasks if t["workers"]}
        counts = dict(matching(self.db, "SELECT post,COUNT(*) FROM directs WHERE post IN ({}) GROUP BY post", ids))
        plans = dict(matching(self.db, "SELECT post,plan FROM teams WHERE post IN ({}) AND plan IS NOT NULL", ids))
        checks = {(post, name): (at, error) for post, name, at, error in matching(self.db,
                  "SELECT post,member,read_at,error FROM board_reads WHERE post IN ({})", ids)}
        # Updates are public replies under a common root. Use their outbox
        # identities to separate successive attempts by the same participant.
        reports = dict(matching(self.db, "SELECT source,msg FROM outbox WHERE source IN ({})",
                       ("model/" + w["sent"][-1] for t in tasks for w in t["workers"] if w.get("sent"))))
        available = set(req["agents"]) | set(req.get("draining", []))
        full = "parallel" in req and self.capacity(req, self.current) <= 0
        limited = self.limited(req)
        visible = []
        for task in tasks:
            if not task["workers"]:
                continue
            post = task["id"]
            plan = plans.get(post)
            lead = task.get("lead")
            captain = next((w for w in task["workers"] if w["name"] == lead), None)
            workers = []
            for worker in task["workers"]:
                w = {k: v for k, v in worker.items() if k not in ("sent","choice","machine","resume")}
                if worker.get("sent"):
                    last = reports.get("model/" + worker["sent"][-1])
                    if last:
                        w["lastPost"] = last
                if not task.get("assignment"):
                    at, error = checks.get((post, w["name"].lower()), (None, None))
                    if at:
                        w["readAt"] = at
                    elif error:
                        w["reason"] = error
                if w.get("state") == "queued":
                    if w["name"] not in available or (captain and not plan
                            and captain.get("state") == "queued" and lead not in available):
                        w["reason"] = "paused"
                    elif captain and not plan and w["name"] != lead:
                        w["reason"] = "waiting_plan"
                    elif (full or w["name"] in limited) and not w.get("reason"):
                        w["reason"] = "capacity"
                workers.append(w)
            item = dict(task, workers=workers, directCount=0 if task.get("assignment") else counts.get(post, 0))
            if plan:
                item["planId"] = plan
            visible.append(item)
        return {"messages": [dict(m, seen=sorted(set(m["seen"] + seen.get(m["id"], [])))) for m in rows],
                "tasks": visible, "revision": revision, "more": more,
                **({"drafts":ops.proposals(self)} if req.get("drafts") else {}),
                **({"activity": self.activity(rows)} if req.get("activity") else {}),
                "mentions": list(self.mentions)}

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
            if stopped or w["name"] not in self.roster or w.get("state") in INACTIVE or w.get("state") in ("stopping", "queued"):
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
                follow = {k: v for k, v in worker.items()
                          if k not in ("turnState", "reason", "run", "error", "deniedMode", "readAt")}
                self.save(dict(task, key="peer-" + d["delivery"], private=bool(d.get("dms")),
                               assignment=task.get("assignment", task["key"]), workers=[
                    dict(follow, messageId=d["delivery"], ownerMessageId=d["delivery"], state="running", sent=[])]))
            self.db.execute("COMMIT")
        except Exception:
            self.db.execute("ROLLBACK")
            raise
        return True

    def stop_seat(self, worker, task):
        # A new assignment can reuse this thread before the old queue drains.
        self.db.execute("UPDATE cursors SET stopped=1 WHERE thread IN "
                        "(SELECT thread FROM seats WHERE thread=? AND post=?)",
                        (worker["threadId"], task["id"]))

    def limited(self, req, delivery=None):
        limits = req.get("limits")
        if not limits:
            return set()
        left = dict(limits)
        for _, w in self.current.values():
            if w["name"] in left and w.get("state") in BUSY:
                left[w["name"]] -= 1
        for key in self.wake_slots:
            if key == delivery:
                continue
            row = self.db.execute("SELECT body FROM inbox WHERE id=?", (key,)).fetchone()
            if row and (member := json.loads(row[0])["name"]) in left:
                left[member] -= 1
        return {name for name, slots in left.items() if slots <= 0}

    def capacity(self, req, latest):
        # A peer wake also starts a turn. Hold its place between the check and
        # the T3 acknowledgement, and release abandoned reservations.
        now = time.monotonic()
        self.wake_slots = {key: expiry for key, expiry in self.wake_slots.items()
                           if expiry > now and self.db.execute("SELECT 1 FROM inbox WHERE id=?", (key,)).fetchone()}
        return min(max(1, min(64, int(req["parallel"]))), req.get("remaining", 64)) - len(self.wake_slots) - sum(
            w.get("state") in BUSY for _, w in latest.values())

    def plan(self, task):
        value = self.db.execute("SELECT plan FROM teams WHERE post=?", (task["id"],)).fetchone()
        return value and value[0]

    def record(self, task, worker, receipt=None):
        evidence = dict(attempt=task["key"], post=task["id"], message=worker["messageId"],
                        receipt=receipt)
        for key in ("ownerMessageId", "turnState", "readAt", "reason", "requestedMode",
                    "resolvedMode", "deniedMode", "provider", "run"):
            if key in worker:
                evidence[key] = worker[key]
        ops.record(self.db, worker["name"], worker["state"], task["root"], worker["threadId"],
                   worker.get("error") or worker.get("reason") or worker.get("model", ""), evidence)

    def missing_plan(self, task, lead, legacy=False):
        # A provider finish is not a plan. No further poll, model or available
        # seat should be needed to settle the rest of this assignment.
        for worker in task["workers"]:
            if worker is lead:
                continue
            old_failure = (legacy and task.get("missingPlan") and worker.get("state") == "failed"
                           and not worker.get("turnState"))
            if worker.get("state") == "queued" or old_failure:
                worker.update(state="never_started", reason="missing_plan")
                self.stop_seat(worker, task)
                self.record(task, worker)
        task["missingPlan"] = True
        if lead["state"] == "completed":
            lead.update(state="blocked", turnState="completed")
        lead.setdefault("reason", "missing_plan")
        self.stop_seat(lead, task)

    def finish(self, task, worker, state, receipt=None):
        worker.update(state=state, turnState=state)
        check = self.db.execute(
            "SELECT read_at,error FROM board_reads WHERE message=? AND post=? AND member=?",
            (worker["messageId"], task["id"], worker["name"].lower()),
        ).fetchone()
        if check:
            self.db.execute("UPDATE board_reads SET active=0 WHERE post=? AND member=?",
                            (task["id"], worker["name"].lower()))
            at, error = check
            if at:
                worker["readAt"] = at
                # A retry in the same turn can succeed. Preserve the first
                # failure in the ledger without marking that turn blocked.
                if worker.get("reason") in READ_ERRORS:
                    worker.pop("reason")
            elif state == "completed" or error:
                worker.setdefault("reason", error or "read_unconfirmed")
        if worker.get("reason") in READ_ERRORS and state in ("completed", "failed"):
            worker["state"] = "blocked"
        if task.get("lead") == worker["name"] and not self.plan(task) and not task.get("assignment"):
            self.missing_plan(task, worker)
        if worker["state"] in INACTIVE:
            self.stop_seat(worker, task)
        self.record(task, worker, receipt)
        self.save(task)

    def linked(self, worker):
        thread = worker["threadId"]
        owner = worker.get("ownerMessageId", worker["messageId"])
        for message in (owner, *self.followers.get((thread, owner), ())):
            if (thread, message) in self.messages:
                yield self.messages[thread, message]

    def repair(self):
        # Build 17 only settled the last steer and marked unstarted seats
        # failed. Reconcile from the actual owner, preserving the original log.
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            for task, worker in self.messages.values():
                owner = worker.get("ownerMessageId")
                if owner and owner != worker["messageId"] and worker.get("state") in ("stopping", "steered"):
                    _, source = self.messages.get((worker["threadId"], owner), (None, None))
                    if not source:
                        worker["reason"] = "owner_missing"
                        self.finish(task, worker, "interrupted")
                    elif source.get("state") in TERMINAL:
                        self.finish(task, worker, source.get("turnState", source["state"]))
                if (task.get("lead") == worker["name"] and not task.get("assignment")
                        and worker.get("state") in TERMINAL and not worker.get("turnState")
                        and worker.get("reason") != "missing_plan"
                        and not self.plan(task)):
                    worker["turnState"] = worker["state"]
                    self.missing_plan(task, worker, legacy=True)
                    self.record(task, worker)
                    self.save(task)

    def state(self, req, task, worker):
        status = req["state"]
        previous = worker.get("state")
        if previous in TERMINAL or (status == "running" and previous not in (None, "starting")):
            return True
        receipt = dict(req.get("receipt") or {})
        if receipt.get("error"):
            receipt["error"] = re.sub(r"(?i)(?:bearer\s+|(?:token|key|secret|password)[=:]\s*)\S+",
                                      "[redacted]", " ".join(receipt["error"].split()))[:240]
            worker.setdefault("error", receipt["error"])
        if receipt.get("errorCategory"):
            worker.setdefault("reason", receipt["errorCategory"])
        for key in ("run", "provider", "requestedMode", "resolvedMode", "deniedMode"):
            if receipt.get(key):
                worker[key] = receipt[key]
        if req.get("model"):
            worker["model"] = req["model"]
        if status == "steered":
            owner = req["ownerMessageId"]
            thread = worker["threadId"]
            if owner == worker["messageId"]:
                raise ValueError("Steer cannot own itself")
            worker["ownerMessageId"] = owner
            self.db.execute("DELETE FROM inbox WHERE thread=?", (thread,))
            _, source = self.messages.get((thread, owner), (None, None))
            if not source:
                worker["reason"] = "owner_missing"
                self.finish(task, worker, "interrupted", receipt)
                return True
            if source.get("state") in TERMINAL:
                self.finish(task, worker, source.get("turnState", source["state"]), receipt)
                return True
            if previous == "stopping" or source.get("state") == "stopping":
                status = "stopping"
        if status in TERMINAL:
            self.finish(task, worker, status, receipt)
            for sibling, peer in self.linked(worker):
                if peer is worker or peer.get("state") in TERMINAL:
                    continue
                # Each steer has its own request, read receipt and outcome.
                # Only provider evidence is common to the entire turn.
                for key in ("run", "provider", "resolvedMode", "deniedMode"):
                    if key in worker:
                        peer[key] = worker[key]
                self.finish(sibling, peer, status, receipt)
        else:
            worker["state"] = status
            self.record(task, worker, receipt)
            self.save(task)
            if status == "stopping" and worker.get("ownerMessageId"):
                self.stop({"threadId": worker["threadId"], "messageId": worker["messageId"]})
        return True

    def stop(self, req):
        targets = set()
        exact = req.get("threadId"), req.get("messageId")
        if all(exact) and exact not in self.messages:
            return False
        # The scale preview may be stale by the time the user confirms it.
        if req.get("queuedOnly") and (not all(exact) or self.messages[exact][1].get("state") != "queued"):
            return False
        candidates = [(exact, self.messages[exact])] if all(exact) else self.messages.items()
        for (thread, msg), (task, worker) in candidates:
            if (task["root"] != req.get("root", task["root"]) or thread != req.get("threadId", thread)
                    or msg != req.get("messageId", msg)):
                continue
            if worker.get("state") not in TERMINAL or self.current[thread][1] is worker:
                targets.update((thread, peer["messageId"]) for _, peer in self.linked(worker))
        for identity in targets:
            thread, _ = identity
            task, worker = self.messages[identity]
            if self.current[thread][1] is worker:
                self.stop_seat(worker, task)
                self.db.execute("DELETE FROM inbox WHERE thread=?", (thread,))
            if worker.get("state") in TERMINAL or worker.get("state") == "stopping":
                continue
            worker["stopRequested"] = True
            ops.record(self.db, "Karan", "stop", task["root"], thread, worker["name"],
                       dict(attempt=task["key"], message=worker["messageId"], run=worker.get("run")))
            if worker.get("state") == "queued":
                worker.pop("reason", None)
                worker["state"] = "stopped"
                if task.get("lead") == worker["name"]:
                    self.missing_plan(task, worker)
            else:
                worker["state"] = "stopping"
            self.save(task)
        return True

    def admit(self, req):
        task = self.links[req["key"]]
        latest = self.latest()
        capacity = self.capacity(req, latest)
        pending = set(req["pending"])
        cancelled = set(req["cancelled"])
        lead = task.get("lead")
        ready = not lead or self.plan(task)
        available = set(req["agents"]) | set(req.get("draining", []))
        limited = self.limited(req)
        result = {}
        for worker in task["workers"]:
            mid = worker["messageId"]
            if mid not in pending:
                continue
            if worker.get("state") != "queued":
                result[mid] = "stopped"
                continue
            if mid in cancelled or latest[worker["threadId"]][1] is not worker:
                worker["state"] = "stopped"
                self.stop_seat(worker, task)
                if worker["name"] == lead and not ready:
                    self.missing_plan(task, worker)
            elif (worker["name"] not in available or worker["name"] in limited
                  or (worker["name"] != lead and not ready) or capacity <= 0):
                continue
            else:
                worker["state"] = "starting"
                self.db.execute("UPDATE board_reads SET active=1 WHERE post=? AND member=?",
                                (task["id"], worker["name"].lower()))
                capacity -= 1
            worker.pop("reason", None)
            worker.pop("deniedMode", None)
            self.record(task, worker)
            result[mid] = worker["state"]
        if result:
            self.save(task)
        return result

    def extend(self, req):
        # Extend one verified assignment in place. Do not republish Karan's
        # request or replace any existing participant's inbox, cursor or run.
        task = self.links[req["key"]]
        extra = req["workers"]
        workers = task["workers"] + extra
        latest = self.latest()
        post = task["id"]
        names = {w["name"] for w in workers}
        if (task["key"].startswith("peer-") or not task.get("lead") or not extra or
                len(workers) > 256 or len(names) != len(workers) or
                len({w["threadId"] for w in workers}) != len(workers) or
                len({w["messageId"] for w in workers}) != len(workers) or
                any(w["name"] not in req["agents"] or w["threadId"] in latest
                    or w["state"] != "queued" for w in extra) or
                any(latest[w["threadId"]][0]["id"] != post for w in task["workers"]) or
                not any(t["id"] == post and w.get("state") in ("queued", "starting", "running", "steered")
                        for t, w in latest.values()) or
                not self.db.execute("SELECT 1 FROM teams WHERE post=? AND NOT reviewed", (post,)).fetchone()):
            raise ValueError("Only a current team assignment can be expanded")
        updated = dict(task, workers=workers)
        self.db.execute("BEGIN")
        try:
            for w in extra:
                self.db.execute("INSERT INTO seats VALUES (?,?,?,?)",
                                (w["threadId"], task["root"], post, w["name"].lower()))
                self.db.execute("INSERT INTO cursors(thread,pos) VALUES (?,?)", (w["threadId"], self.chat.seq))
            ops.prepare(self.db,req,updated)
            self.save(updated)
            self.db.execute("COMMIT")
        except Exception:
            self.db.execute("ROLLBACK")
            self.load()
            raise
        return {"root": task["root"], "id": post, "folder": self.folder.name}

    def briefing(self, req):
        # The app delivers only this admitted worker’s public assignment. Opening
        # the UI, preparing a turn or delivering the text is not an agent read.
        task = self.links[req["key"]]
        worker = next((w for w in task["workers"] if w["messageId"] == req["messageId"]), None)
        if not worker or worker["state"] != "starting" or worker["threadId"] != req["threadId"]:
            return None
        member = worker["name"].lower()
        post = task["id"]
        if not self.db.execute("""
            SELECT 1 FROM board_reads b JOIN cursors c ON c.thread=b.thread
            WHERE b.post=? AND b.member=? AND b.message=? AND b.active AND NOT c.stopped
        """, (post, member, req["messageId"])).fetchone():
            return None
        def fetch(mid):
            return api.read(self.store, member, {"id": mid, "peek": True})["messages"][0]

        message = fetch(post)
        if message["from"] != HUMAN or not message["text"].strip():
            return None
        packet = {"request": message["text"]}
        lead = task.get("lead")
        if lead and lead != worker["name"]:
            plan = self.plan(task)
            if not plan:
                return None
            published = fetch(plan)
            if published["from"] != lead.lower() or published.get("reply_to") != post:
                return None
            packet["plan"] = published["text"]
        if task["root"] != post:
            packet["original"] = fetch(task["root"])["text"]
        self.collect()
        omit = {post, task["root"], self.plan(task)}
        context = [self.rows[mid] for mid in self.topics.get(task["root"], {}) if mid not in omit]
        packet["recent"] = [dict(author=m["author"], text=m["text"][:1200]) for m in context[-6:]]
        worker["briefed"] = True
        self.save(task)
        return packet

    def accept_reply(self, task, worker, req):
        # Only a completed assistant message on the matched T3 run may
        # acknowledge an in-app briefing. Keep the CLI read/plan path intact.
        if (not worker.get("briefed") or worker.get("state") not in ("starting", "running")
                or req.get("threadId") != worker["threadId"]):
            return False
        post = task["id"]
        header, _, body = req["text"].strip().partition("\n")
        header, body = header.strip(), body.strip()
        planning = header == "Team plan " + post
        if not planning and header != "Home " + post:
            return False
        if planning and (worker["name"] != task.get("lead") or not body):
            return False
        member, thread = worker["name"].lower(), worker["threadId"]
        active = self.db.execute("""
            SELECT 1 FROM board_reads b JOIN cursors c ON c.thread=b.thread
            WHERE b.post=? AND b.member=? AND b.message=? AND b.active AND NOT c.stopped
        """, (post, member, worker["messageId"])).fetchone()
        if not active:
            return False
        at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        evidence = dict(attempt=task["key"], post=post, message=worker["messageId"],
                        source=req["source"], channel="relay")
        if self.db.execute("""
            UPDATE board_reads SET read_at=?, error=NULL
            WHERE post=? AND member=? AND active AND read_at IS NULL
        """, (at, post, member)).rowcount:
            self.db.execute("INSERT OR IGNORE INTO receipts VALUES (?,?)", (post, member))
            ops.record(self.db, member, "board_read", task["root"], thread,
                       evidence=dict(evidence, readAt=at))
        if planning and not self.plan(task):
            # Publish first. The durable outbox reuses this exact post after a restart.
            published = self.publish("model/" + req["source"], member, PLAN + body, post)
            if self.db.execute("""
                UPDATE teams SET plan=? WHERE post=? AND lead=? AND plan IS NULL
            """, (published["id"], post, member)).rowcount:
                ops.record(self.db, member, "plan", task["root"], thread, published["id"], evidence)
        elif body:
            self.publish("model/" + req["source"], member, body, task["root"])
        return True

    def handle(self, req):
        # Pausing a profile blocks new work, without revoking the channel
        # membership of a writer while its current task is still running.
        draining = set(req.get("draining", []))
        active = (w["name"] for _, w in self.latest().values() if w.get("state") in BUSY
                  or (w.get("state") == "queued" and w["name"] in draining))
        self.sync(list(dict.fromkeys([*req["agents"], *active])))
        op = req["op"]
        if op in ("admit", "stop", "state", "wait"):
            self.db.execute("BEGIN IMMEDIATE")
            try:
                result = self.transition(req)
                self.db.commit()
                return result
            except Exception:
                self.db.rollback()
                self.load()
                raise
        if op == "briefing":
            return self.briefing(req)
        if op == "extend":
            return self.extend(req)
        if op in ("review", "apply", "undo"):
            from integration import review
            if not any(t["root"] == req["root"] for t in self.links.values()):
                raise ValueError("Unknown topic")
            result = review(self.db,req)
            if result.get("ready"):
                result["folder"] = self.folder.name
                verifier = next((w["name"].lower() for t in self.links.values()
                                 if t["root"] == req["root"] for w in t["workers"]), None)
                if verifier:
                    result["verifier"] = verifier
            ops.record(self.db,"Karan",op,req["root"],detail=result.get("error") or result.get("commit") or "",
                       evidence={k:result.get(k) for k in ("heads", "branch", "tests", "override")})
            return result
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
                    for w in t["workers"] if w.get("state") in ("starting", "running", "stopping")
                    and w.get("ownerMessageId", w["messageId"]) == w["messageId"]]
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
            if req.get("wake"):
                if notice["name"] not in req["agents"]:
                    return False
                room = self.capacity(req, self.latest())
                if (notice["name"] in self.limited(req, req["delivery"])
                        or (room <= 0 and req["delivery"] not in self.wake_slots)):
                    return "busy"
                self.wake_slots[req["delivery"]] = time.monotonic() + 120
            return True
        if op == "post":
            root = req.get("root")
            task = self.links.get(req["key"])
            if task and req.get("launch"):
                return {"root":task["root"],"id":task["id"],"folder":self.folder.name}
            if not task:
                workers = req["workers"]
                if len(workers) > 256 or any(w["name"] not in req["agents"] for w in workers):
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
                task = {"id": post["id"], "root": post["root"], "workers": workers, "baseBranch": req.get("baseBranch"),
                        "at": post["at"], "key": req["key"]}
                if req.get("repositories") is not None:
                    task["repositories"] = req["repositories"]
                self.db.execute("BEGIN")
                try:
                    if lead:
                        task["lead"] = lead
                        self.db.execute("INSERT INTO teams(post,lead) VALUES (?,?)", (post["id"], lead.lower()))
                    task["title"]=req["text"].strip()[:220]
                    if req.get("goal"):
                        task["goal"]=req["goal"]
                    ops.prepare(self.db,req,task)
                    ops.record(self.db,"Karan","task" if workers else "comment",task["root"],detail=task["id"],
                               evidence={"text":ops.digest(req["text"])})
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
                    self.load()
                    raise
            return {"root": task["root"], "id": task["id"], "folder": self.folder.name}
        if op == "trace":
            task = self.links[req["key"]]
            worker = next(w for w in task["workers"] if w["messageId"] == req["messageId"])
            self.db.execute("BEGIN IMMEDIATE")
            try:
                for item in req["events"]:
                    evidence = dict(item["evidence"], attempt=task["key"], post=task["id"],
                                    message=worker["messageId"])
                    if not ops.new_trace(self.db, worker["threadId"], evidence):
                        continue
                    ops.record(self.db,worker["name"],item["action"],task["root"],worker["threadId"],
                               item.get("detail",""),evidence)
                self.db.commit()
            except Exception:
                self.db.rollback()
                raise
            return True
        if op != "update":
            raise ValueError("Unknown request")
        task = self.links[req["key"]]
        worker = next(w for w in task["workers"] if w["messageId"] == req["messageId"])
        sent = worker.setdefault("sent", [])
        if not task.get("private") and req["source"] not in sent and req["text"].strip():
            if not self.accept_reply(task, worker, req):
                self.publish("model/" + req["source"], worker["name"].lower(), req["text"],
                             task["root"], int(task["id"].split(":")[1]))
            sent.append(req["source"])
            self.save(task)
        return True

    def transition(self, req):
        if req["op"] == "admit":
            return self.admit(req)
        if req["op"] == "stop":
            return self.stop(req)
        task = self.links[req["key"]]
        worker = next(w for w in task["workers"] if w["messageId"] == req["messageId"])
        if req["op"] == "wait":
            reason = req["reason"]
            if reason not in WAITS:
                raise ValueError("Unknown queue wait")
            if worker.get("state") == "queued" and worker.get("reason") != reason:
                worker["reason"] = reason
                if reason == "permission" and worker.get("requestedMode"):
                    worker["deniedMode"] = worker["requestedMode"]
                else:
                    worker.pop("deniedMode", None)
                self.record(task, worker)
                self.save(task)
            return True
        return self.state(req, task, worker)


class HomeClient(Client):
    def call(self, name, params=None, http_timeout=60):
        # Bound each local Home/brief page, including connection setup. The
        # upstream one-minute socket timeout can outlive the agent command
        # and prevent recording why the team did not start. Waits keep their
        # own deadlines.
        if name == "read" and params and params.get("thread"):
            http_timeout = min(http_timeout, 5)
        return super().call(name, params, http_timeout=http_timeout)

    def read(self, *args, **kwargs):
        if kwargs.get("peek"):
            return super().read(*args, **kwargs)
        directory = Path(os.environ["SWARMCHAT_CONFIG_DIR"])
        member = directory.name
        db = sqlite3.connect(directory.parent / "board.sqlite")
        try:
            # Only an authenticated agent fetching this exact post after
            # admission can satisfy the gate. A GUI read or reaction cannot.
            pending = db.execute("""
                SELECT post,root,thread,attempt,message FROM board_reads
                WHERE member=? AND active=1 AND read_at IS NULL AND (root=? OR post=?)
            """, (member, kwargs.get("thread"), kwargs.get("id"))).fetchall()
            try:
                result = super().read(*args, **kwargs)
            except ClientError as exc:
                denied = exc.status in (401, 403) or re.search(
                    r"permission denied|operation not permitted|errno (?:1|13)\]", str(exc), re.IGNORECASE)
                reason = "read_denied" if denied else "read_unreachable"
                with db:
                    for post, root, thread, attempt, message in pending:
                        if db.execute("""
                            UPDATE board_reads SET error=? WHERE post=? AND member=? AND active=1
                            AND read_at IS NULL AND error IS NULL
                        """, (reason, post, member)).rowcount:
                            ops.record(db, member, reason, root, thread, evidence=dict(
                                attempt=attempt, post=post, message=message, errorCategory=reason))
                raise
            messages = result.get("messages", [])
            if not messages:
                return result
            if sys.argv[2:3] == ["home"]:
                seen = {m[0] for m in matching(db,
                    "SELECT msg FROM receipts WHERE msg IN ({}) AND member=?",
                    (m["id"] for m in messages), (member,))}
                seen.difference_update(row[0] for row in pending)
                result["messages"] = messages = [m for m in messages if m["id"] not in seen]
            with db:
                db.executemany("INSERT OR IGNORE INTO receipts VALUES (?,?)",
                               [(m["id"], member) for m in messages])
                delivered = {m["id"] for m in messages if m["from"] == HUMAN and m["text"].strip()}
                for post, root, thread, attempt, message in pending:
                    if post not in delivered:
                        continue
                    at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
                    if db.execute("""
                        UPDATE board_reads SET read_at=? WHERE post=? AND member=?
                        AND active=1 AND read_at IS NULL
                    """, (at, post, member)).rowcount:
                        ops.record(db, member, "board_read", root, thread, evidence=dict(
                            attempt=attempt, post=post, message=message, readAt=at))
            return result
        finally:
            db.close()


def room_command(args):
    """Task-aware wrappers. SwarmChat owns every message, including private bodies.
    The local journal only maps its IDs to a Home assignment and T3 recipient.
    """
    from swarmchat.cli import clean
    directory = Path(os.environ["SWARMCHAT_CONFIG_DIR"])
    member = directory.name
    client = HomeClient()
    db = sqlite3.connect(directory.parent / "board.sqlite")
    action, post, *rest = args
    try:
        if action == "verify":
            from integration import verify
            return verify(db, member, post, rest[0])
        if action in ("share","propose","run"):
            return ops.submit(db,member,post,action,rest)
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
                    check = db.execute("""
                        SELECT read_at,active,attempt,thread FROM board_reads WHERE post=? AND member=?
                    """, (post, member)).fetchone()
                    if check and not (check[0] and check[1]):
                        raise ValueError(f"Read the shared request with home {seats[member]} before planning.")
                    result = client.send(chat="#home", text=PLAN + rest[0], reply_to=post)
                    plan = result["message"]["id"]
                    with db:
                        if not db.execute("""
                            UPDATE teams SET plan=? WHERE post=? AND plan IS NULL AND EXISTS(
                                SELECT 1 FROM seats JOIN cursors USING(thread)
                                WHERE post=? AND member=? AND NOT stopped
                            )
                        """, (plan, post, post, member)).rowcount:
                            raise ValueError("The assignment stopped or already received a plan.")
                        ops.record(db, member, "plan", seats[member], check[3] if check else "",
                                   plan, dict(post=post, attempt=check[2] if check else None))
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
                    db.execute("INSERT INTO directs(msg,post,sender,recipient,at) VALUES (?,?,?,?,?)",
                               (msg, post, member, recipient, result["message"]["at"]))
                    ops.record(db,member,"dm",seats[member],detail=recipient,evidence={"id":msg})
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


def map_page():
    """Embed the MIT-licensed SwarmChat MapView shipped in this bundle.

    Take complete units from the pinned page. Omit the standalone login, network
    client, and router. Nothing from the project or a message becomes HTML here.
    """
    page = ROOT / "swarmchat" / "page"
    source = (page / "app.js").read_text(encoding="utf-8")
    css = (page / "app.css").read_text(encoding="utf-8")
    def section(start, end):
        i = source.index(start)
        return source[i:source.index(end, i)]
    script = "\n".join([
        section("'use strict';", "let TOKEN ="),
        section("const S = {", "async function loadSnapshot()"),
        section("function avatar(id,", "const side = {"),
        section("const FLIGHT =", "const AHEAD ="),
        section("const PALETTE =", "// An agent picked on the map:"),
        section("function ink() {", "// --------------------------------"),
        (ROOT / "map.js").read_text(encoding="utf-8"),
    ])
    return """<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:">
<title>SwarmChat Map</title><style>""" + css + """
#main { height: 100%; }
</style></head><body class="layout-map"><main id="main"></main><section id="pane"></section>
<script>""" + script + "</script></body></html>"


def dispatch(rooms, req):
    if req["op"] == "map":
        return map_page()
    if req["op"] == "probe":
        from runner import probe
        return probe(req["provider"],req["sandbox"])
    # The original room retains its exact disk path. Named swarms have independent
    # stores, CLI identities and delivery journals, even when a display name changes.
    project = req["repo"]
    if not project:
        raise ValueError("No project")
    spaces = req.get("spaces") or [dict(req, id="")]
    if not any(space["id"] == "" for space in spaces):
        raise ValueError("Missing project board")
    selected = {}
    for space in spaces:
        sid = space["id"]
        if sid in selected or (sid and not re.fullmatch(r"[0-9a-f-]{32,36}", sid)):
            raise ValueError("Invalid swarm")
        key = project if not sid else json.dumps([project, sid], separators=(",", ":"))
        if key not in rooms:
            rooms[key] = Home(key)
        selected[sid] = (rooms[key], space)
    op = req["op"]

    if op in ("post","inbox","read"):
        ops.route(selected)
    if op=="insights":
        return ops.insights(selected)
    if op=="audit":
        room=selected[req.get("space","")][0]
        return ops.audit(room.db, req.get("after",-1), req.get("limit",120), room.audit_cache)
    if op=="decision":
        room=selected[req.get("space","")][0]
        ops.record(room.db,"Karan",req["choice"],req.get("root",""),detail=req["title"],evidence=req.get("evidence"))
        return True
    if op=="queued":
        first = selected[""][0]
        keys=list(selected)
        blocked=False
        for _ in keys:
            sid=keys[first.next_room%len(keys)]
            first.next_room+=1
            room,space=selected[sid]
            available = set(space["agents"]) | set(space.get("draining", []))
            if not available:
                continue
            if not room.db.execute("SELECT 1 FROM launches LIMIT 1").fetchone():
                continue
            slots=room.capacity(dict(parallel=space.get("parallel",64)),room.latest())
            item=ops.queued(room,set(req.get("exclude",[])),slots,available - room.limited(space))
            if item=="waiting":
                blocked=True
                continue
            if item:
                return dict(item,space=sid)
        return "waiting" if blocked else None

    def send(sid):
        room, space = selected[sid]
        scoped = dict(req, agents=space["agents"], draining=space.get("draining", []),
                      limits=space.get("limits", {}))
        # A revision supplied for the combined board cannot validate a single
        # room, even if the client previously had just General open.
        if op == "read" and len(selected) > 1:
            scoped.pop("revision", None)
        if "parallel" in space:
            scoped["parallel"] = space["parallel"]
        if op in ("admit", "check"):
            scoped["remaining"] = 64 - sum(
                len(other.wake_slots) + sum(w.get("state") in ("running", "starting", "steered", "stopping")
                                             for _, w in other.latest().values())
                for other, _ in selected.values() if other is not room)
        return room.handle(scoped)

    # The aggregate is only a view. No aggregate message goes back through the
    # agents' inboxes. Resolve events by durable IDs, never the open UI tab.
    if op == "read" and len(selected) > 1:
        revision = json.dumps([(sid, room.revision(space)) for sid, (room, space) in selected.items()])
        if req.get("revision") == revision:
            return None
        result = {"messages": [], "tasks": [], "mentions": [], "more": False, "revision": revision}
        if req.get("activity"):
            result["activity"] = []
        if req.get("drafts"):
            result["drafts"]=[]
        revisions = []
        for sid in selected:
            page = send(sid)
            revisions.append((sid, page["revision"]))
            for field in ("messages", "tasks", "activity", "drafts"):
                if field in result:
                    result[field].extend(dict(item, space=sid) for item in page.get(field, []))
            result["mentions"].extend(page["mentions"])
            result["more"] |= page["more"]
        # The first read can sync new members. Cache the versions we actually served.
        result["revision"] = json.dumps(revisions)
        for field in ("messages", "tasks", "activity"):
            if field in result:
                result[field].sort(key=lambda item: item["at"])
        return result
    if op in ("inbox", "recover"):
        return [entry for sid in selected for entry in send(sid)]
    if op == "stop" and req.get("space") is not None:
        return send(req["space"]) if req["space"] in selected else False
    if op == "stop" and not (req.get("root") or req.get("threadId")):
        for sid in selected:
            send(sid)
        return True
    if op in ("read", "recall", "post"):
        return send(req.get("space", ""))
    if len(selected) == 1:
        return send("")
    for sid, (room, _) in selected.items():
        if req.get("key") in room.links:
            return send(sid)
        if req.get("root") and any(t["root"] == req["root"] for t in room.links.values()):
            return send(sid)
        if req.get("threadId") in room.latest():
            return send(sid)
        if req.get("delivery") and room.db.execute(
                "SELECT 1 FROM inbox WHERE id=?", (req["delivery"],)).fetchone():
            return send(sid)
    if op in ("check", "ack", "stop"):
        return False
    raise ValueError("Unknown project event")


def main():
    os.umask(0o077)
    if sys.argv[1:2] == ["cli"] and len(sys.argv) >= 3 and sys.argv[2] in ("home", "plan", "brief", "dm","propose","share","run","verify"):
        if len(sys.argv) != {"home": 4, "plan": 5, "brief": 4, "dm": 6,"share":6,"propose":7,"run":5,"verify":5}[sys.argv[2]]:
            sys.exit("Usage: home ROOT | plan POST TEXT | brief POST | dm POST NAME TEXT")
        try:
            return room_command(sys.argv[2:])
        except ValueError as exc:
            sys.exit(str(exc))
    if sys.argv[1:] and sys.argv[1] == "cli":
        from swarmchat import cli
        cli.Client = HomeClient
        return cli.main(sys.argv[2:])
    rooms = {}
    try:
        for line in sys.stdin:
            try:
                req = json.loads(line)
                response = {"value": dispatch(rooms, req)}
            except Exception as exc:
                print("SwarmChat:", type(exc).__name__, file=sys.stderr)
                response = {"error": "SwarmChat could not access this board."}
            print(json.dumps(response, ensure_ascii=True), flush=True)
    finally:
        for room in rooms.values():
            room.close()


if __name__ == "__main__":
    sys.exit(main())
