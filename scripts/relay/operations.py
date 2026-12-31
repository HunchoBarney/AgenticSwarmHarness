"""Project-local execution records, replay envelopes and inter-room mail."""

from datetime import datetime, timezone
import hashlib
import json
import re
import uuid


def init(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS traced(thread TEXT, run TEXT, item TEXT, PRIMARY KEY(thread,run,item));
        CREATE TABLE IF NOT EXISTS live_traces(thread TEXT, run TEXT, item TEXT, status TEXT,
            PRIMARY KEY(thread,run,item));
        CREATE TABLE IF NOT EXISTS launches(batch TEXT PRIMARY KEY, job TEXT, ids TEXT, payload TEXT);
        CREATE TABLE IF NOT EXISTS ledger(seq INTEGER PRIMARY KEY, data TEXT NOT NULL, digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY, post TEXT, sender TEXT,
            destination TEXT, content TEXT, delivered TEXT);
        CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, post TEXT, member TEXT, kind TEXT, title TEXT, body TEXT);
        CREATE TABLE IF NOT EXISTS routes(name TEXT PRIMARY KEY, room TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS source_roots(post TEXT, member TEXT, roots TEXT, PRIMARY KEY(post,member));
        CREATE TABLE IF NOT EXISTS machines(post TEXT, member TEXT, provider TEXT, sandbox TEXT,
            PRIMARY KEY(post,member));
        CREATE TABLE IF NOT EXISTS board_reads(post TEXT, member TEXT, root TEXT, thread TEXT, attempt TEXT,
            message TEXT, active INTEGER, read_at TEXT, error TEXT, PRIMARY KEY(post,member));
        CREATE INDEX IF NOT EXISTS pending_read ON board_reads(member,active,root);
    """)


def new_trace(db, thread, evidence):
    # Keep the original three-column receipt usable by Previous build.
    # A live observation must never consume or overwrite the final result.
    key = thread, evidence["run"], evidence["item"]
    status = evidence.get("status")
    if status in ("idle", "pending", "running", "waiting"):
        return db.execute("""
            INSERT INTO live_traces SELECT ?,?,?,?
            WHERE NOT EXISTS (SELECT 1 FROM traced WHERE thread=? AND run=? AND item=?)
            ON CONFLICT(thread,run,item) DO UPDATE SET status=excluded.status
            WHERE live_traces.status IS NOT excluded.status
        """, (*key, status, *key)).rowcount
    if db.execute("INSERT OR IGNORE INTO traced(thread,run,item) VALUES (?,?,?)", key).rowcount:
        db.execute("DELETE FROM live_traces WHERE thread=? AND run=? AND item=?", key)
        return True
    return False


def digest(data):
    return hashlib.sha256(data.encode()).hexdigest()


def record(db, actor, action, root="", thread="", detail="", evidence=None):
    own = not db.in_transaction
    if own:
        db.execute("BEGIN IMMEDIATE")
    try:
        last = db.execute("SELECT digest FROM ledger ORDER BY seq DESC LIMIT 1").fetchone()
        event = dict(
            at=datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            actor=actor,
            action=action,
            root=root,
            thread=thread,
            detail=detail[:1200],
            previous=last[0] if last else "",
            evidence=evidence,
        )
        data = json.dumps(event, sort_keys=True, separators=(",", ":"))
        db.execute("INSERT INTO ledger(data,digest) VALUES (?,?)", (data, digest(data)))
        if own:
            db.commit()
    except Exception:
        if own:
            db.rollback()
        raise


def audit(db, after=0, limit=120, cache=None):
    # Host writes are append-only. A different writer (including a CLI) or a
    # restart invalidates the verified prefix. Fetch the requested page separately.
    version = db.execute("PRAGMA data_version").fetchone()[0]
    count, head, valid = (cache or {}).get(version, (0, "", True))
    for seq, data, sha in db.execute(
        "SELECT seq,data,digest FROM ledger WHERE seq>? ORDER BY seq", (count,)
    ):
        count += 1
        try:
            valid = valid and seq == count and digest(data) == sha and json.loads(data)["previous"] == head
        except (ValueError, TypeError, KeyError):
            valid = False
        head = sha
    if cache is not None:
        cache.clear()
        cache[version] = (count, head, valid)
    limit = max(1, min(limit, 500))
    start = max(0, count - limit) if after < 0 else after
    rows = []
    for seq, data, sha in db.execute(
        "SELECT seq,data,digest FROM ledger WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?",
        (start, count, limit),
    ):
        try:
            rows.append(dict(json.loads(data), seq=seq, digest=sha))
        except (ValueError, TypeError, KeyError):
            valid = False
    return dict(valid=valid, count=count, head=head, entries=rows)


def prepare(db, req, task):
    payload = req.get("launch")
    workers = req["workers"]
    if not workers:
        return
    if payload:
        db.execute(
            "INSERT INTO launches VALUES (?,?,?,?)",
            (
                str(uuid.uuid4()),
                task["key"],
                json.dumps([w["messageId"] for w in workers]),
                json.dumps(payload),
            ),
        )
    for w in workers:
        if payload:
            mode = payload.get("checkout", {}).get("runtimeMode")
            if mode:
                w.setdefault("requestedMode", mode)
            if payload.get("requireRead"):
                db.execute(
                    """INSERT INTO board_reads(post,member,root,thread,attempt,message,active)
                       VALUES (?,?,?,?,?,?,?)""",
                    (task["id"], w["name"].lower(), task["root"], w["threadId"], task["key"], w["messageId"],
                     int(w.get("state") != "queued")),
                )
        machine = w.get("machine")
        if machine:
            from runner import validate

            validate(machine["provider"], machine["sandbox"])
            roots = payload.get("repositories") or [payload["workspace"]]
            db.execute(
                "INSERT OR REPLACE INTO source_roots VALUES (?,?,?)",
                (task["id"], w["name"].lower(), json.dumps(roots)),
            )
            db.execute(
                "INSERT OR REPLACE INTO machines VALUES (?,?,?,?)",
                (task["id"], w["name"].lower(), machine["provider"], machine["sandbox"]),
            )
        record(
            db,
            w["name"],
            "assigned",
            task["root"],
            w["threadId"],
            w.get("model", ""),
            dict(
                post=task["id"],
                attempt=task["key"],
                message=w["messageId"],
                requestedMode=w.get("requestedMode"),
                provider=w.get("provider"),
                machine=machine,
                base=task.get("baseBranch"),
                repositories=task.get("repositories"),
            ),
        )


def queued(room, exclude, slots, agents):
    blocked = False
    batches = list(room.db.execute("SELECT batch,job,ids FROM launches ORDER BY rowid"))
    for _ in batches:
        batch, key, ids = batches[room.next_batch % len(batches)]
        room.next_batch += 1
        task = room.links.get(key)
        mids = set(json.loads(ids))
        waiting = (
            [w for w in task["workers"] if w["messageId"] in mids and w.get("state") == "queued"]
            if task
            else []
        )
        if not waiting:
            room.db.execute("DELETE FROM launches WHERE batch=?", (batch,))
        else:
            # Never let a paused member or an unavailable lead hide another
            # runnable batch. Keep the original envelope for a later resume.
            needs_plan = task.get("lead") and not room.plan(task)
            ready = [
                w for w in waiting
                if w["messageId"] not in exclude and w["name"] in agents
                and (not needs_plan or w["name"] == task["lead"])
            ]
            if not ready or slots <= 0:
                if not any(w["messageId"] not in exclude and w["name"] in agents for w in waiting):
                    continue
                blocked = True
                continue
            payload = room.db.execute("SELECT payload FROM launches WHERE batch=?", (batch,)).fetchone()[0]
            return dict(
                key=key,
                root=task["root"],
                id=task["id"],
                folder=room.folder.name,
                workers=ready,
                launch=json.loads(payload),
            )
    return "waiting" if blocked else None


def submit(db, member, post, action, args):
    seat = db.execute(
        """SELECT s.root,s.thread FROM seats s JOIN cursors c USING(thread)
                      WHERE s.post=? AND s.member=? AND NOT stopped""",
        (post, member),
    ).fetchone()
    if not seat:
        raise ValueError("Assignment stopped or unavailable")
    root, thread = seat
    if action == "run":
        from runner import execute

        machine = db.execute(
            "SELECT provider,sandbox FROM machines WHERE post=? AND member=?", (post, member)
        ).fetchone()
        if not machine:
            raise ValueError("No sandbox assigned")
        allowed = db.execute(
            "SELECT roots FROM source_roots WHERE post=? AND member=?", (post, member)
        ).fetchone()
        return execute(db, member, root, thread, machine, args[0],
                       json.loads(allowed[0]) if allowed else [], post)
    uid = str(uuid.uuid4())
    with db:
        if action == "share":
            dest, content = args
            target = db.execute(
                "SELECT room FROM routes WHERE name=?", (dest.lstrip("@").lower(),)
            ).fetchone()
            if not target or not content.strip() or len(content) > 8000:
                raise ValueError("Choose a connected project swarm and a short public update")
            db.execute(
                "INSERT INTO transfers VALUES (?,?,?,?,?,NULL)", (uid, post, member, target[0], content)
            )
            record(db, member, "shared", root, thread, dest, dict(id=uid, sha256=digest(content)))
        else:
            kind, title, content = args
            if (
                kind not in ("skill", "issue")
                or not 0 < len(title.strip()) <= 120
                or not 0 < len(content.strip()) <= 8000
            ):
                raise ValueError("Expected skill or issue, title and Markdown instructions")
            db.execute("INSERT INTO drafts VALUES (?,?,?,?,?,?)", (uid, post, member, kind, title, content))
            record(db, member, "proposed " + kind, root, thread, title, dict(id=uid, sha256=digest(content)))
    print("Submitted", uid)
    return 0


def route(selected):
    # Only explicit shares cross rooms. Native DMs, tool output and history never do.
    names = {
        sid: ("general" if not sid else re.sub(r"\s+", "_", s.get("name", sid)).lower())
        for sid, (_, s) in selected.items()
        if s["agents"]
    }
    for sid, (source, _) in selected.items():
        links = {(name, other) for other, name in names.items() if other != sid}
        if links != set(source.db.execute("SELECT * FROM routes")):
            source.db.execute("DELETE FROM routes")
            source.db.executemany("INSERT INTO routes VALUES (?,?)", links)
        for uid, post, member, dest, content in source.db.execute(
            "SELECT id,post,sender,destination,content FROM transfers WHERE delivered IS NULL LIMIT 50"
        ).fetchall():
            if dest not in names or sid not in names or dest == sid:
                continue
            target = selected[dest][0]
            original = source.roots.get(post)
            if not original:
                source.collect()
                original = source.roots.get(post)
            if not original:
                continue
            author = source.store.display(member)
            source.publish("share/" + uid, member, "→ @" + names[dest] + "\n" + content, original)
            # Deliver to live topics only. An idle destination gets a public post, never a paid wake.
            roots = sorted(
                {
                    t["root"]
                    for t, w in target.latest().values()
                    if w.get("state") in ("running", "starting", "steered", "queued")
                }
            )
            sender = "relay.bridge"
            if sender not in target.store.users:
                target.store.add_user(sender, "Relay")
            for root in roots or [None]:
                msg = target.publish(
                    "incoming/" + uid + "/" + str(root),
                    sender,
                    "From @" + author + " · @" + names[sid] + "\n" + content,
                    root,
                )
                record(
                    target.db, author, "received", msg["root"], "", names[sid], dict(id=uid, post=msg["id"])
                )
            source.db.execute("UPDATE transfers SET delivered=? WHERE id=?", (msg["id"], uid))


def proposals(room):
    return [
        dict(
            id=uid,
            root=room.roots.get(post, post),
            actor=room.store.display(member),
            kind=kind,
            title=title,
            body=body,
        )
        for uid, post, member, kind, title, body in room.db.execute(
            "SELECT * FROM drafts ORDER BY rowid DESC LIMIT 100"
        )
    ]


def insights(selected):
    # Restrict reflection to a project. No private messages, raw CLI output or secrets.
    result = []
    for sid, (room, space) in selected.items():
        if not space["agents"]:
            continue
        dreams = {t["root"] for t in room.links.values() if t.get("goal") == "dream"}
        for data, sha in room.db.execute("SELECT data,digest FROM ledger ORDER BY seq DESC LIMIT 240"):
            event = json.loads(data)
            if event["action"] not in (
                "blocked",
                "failed",
                "completed",
                "file_change",
                "command_execution",
                "remote exit",
                "apply",
                "review",
                "interrupted",
            ):
                continue
            if event["root"] in dreams:
                continue
            result.append(
                dict(
                    at=event["at"],
                    actor=event["actor"],
                    action=event["action"],
                    detail=event["detail"][:160],
                    topic=event["root"],
                    ref=sha[:12],
                    swarm=space.get("name", "General"),
                )
            )
    return sorted(result, key=lambda x: x["at"])[-80:]
