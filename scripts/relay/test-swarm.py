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
        assert not call("apply", override=True, commit=preview["commit"], **inputs)["ready"]
        (project / "base").write_text("initial\n")
        assert not call("apply", commit=preview["commit"], **inputs)["ready"]
        assert call("apply", override=True, commit=preview["commit"], **inputs)["ready"]
        assert (project / "Maya").exists() and (project / "Rowan").exists()
        assert call("undo", commit=preview["commit"], **inputs)["ready"]
        assert git(project,"diff",initial,"HEAD") == ""
        for path in paths:
            edit(Path(path), "base", path)
        assert not call("review", **inputs)["ready"]
        print("PASS isolated branches, clean preview, dirty refusal, apply, undo and conflict")


def check_team():
    # Separate sessions on two simultaneous objectives with the very same people.
    def jobs(suffix):
        return [dict(w, threadId=w["name"]+suffix, messageId=w["messageId"]+suffix,
                     state="running") for w in workers]
    project = "team"
    def board(op, **inputs):
        return call(op, repo=project, **inputs)
    team = board("post", key="team", text="Implement search", workers=jobs("-1"), lead="Pixel")
    post = team["id"]
    def cli(name, *args, reject=False):
        path = (Path(home) / "Library/Application Support/Relay/SwarmChat"
                / team["folder"] / name.lower() / "swarmchat")
        result = subprocess.run([str(path), *args], env=env, text=True, capture_output=True, timeout=15)
        assert (result.returncode != 0) == reject, result.stderr
        return result.stdout
    def finish(name, key="team", message=None):
        board("state", key=key, messageId=message or "message-"+name+"-1", state="completed")
    def drain():
        for d in board("inbox"):
            board("ack", delivery=d["delivery"], status="sent")
    if round_number == 1:
        assert board("read")["tasks"][0]["lead"] == "Pixel"
        other = board("post", key="other", text="Other", workers=jobs("-2"), lead="Rowan")
        cli("Maya", "plan", post, "Fake plan", reject=True)
        cli("Pixel", "plan", post, "Maya owns UI, Rowan tests")
        assert "Maya owns UI" in cli("Rowan", "brief", post)
        assert "Implement search" in cli("Rowan", "brief", post)
        assert "Maya owns UI" in board("read")["messages"][-1]["text"]
        assert not any(d["threadId"].endswith("-2") for d in board("inbox"))
        drain()
        cli("Maya", "dm", post, "Maya", "Self", reject=True)
        cli("Maya", "dm", post, "Unknown", "Test", reject=True)
        cli("Maya", "dm", post, "@Rowan", "private detail 93")
        mail, = board("inbox")
        assert mail["threadId"] == "Rowan-1" and mail["direct"] and "Maya" in mail["text"]
        assert "private detail" not in json.dumps(mail)
        assert "private detail" not in json.dumps(board("read"))
        assert "activity" not in board("read")
        graph = board("read", activity=True)
        assert "private detail" not in json.dumps(graph)
        pair, = [event for event in graph["activity"] if event["kind"] == "dm"]
        assert (pair["from"], pair["to"], pair["root"]) == ("Maya", "Rowan", team["root"])
        assert "private detail" not in cli("Rowan", "home", other["root"])
        assert "private detail" not in cli("Pixel", "home", team["root"])
        return mail
    mail, = board("inbox")
    assert mail == pending_dm
    assert "private detail 93" in cli("Rowan", "home", team["root"])
    assert "private detail 93" not in cli("Rowan", "home", team["root"])
    assert "private detail 93" in cli("Rowan", "read", "maya", "--last", "1")
    board("ack", delivery=mail["delivery"], status="sent")
    assert not board("inbox")
    cli("Maya", "dm", post, "Rowan", "Already read")
    pending, = board("inbox")
    assert "Already read" in cli("Rowan", "home", team["root"])
    assert not board("check", delivery=pending["delivery"])
    assert not board("inbox")
    finish("Maya")
    cli("Rowan", "dm", post, "maya", "Tested")
    back, = board("inbox")
    assert back["threadId"] == "Maya-1" and back["direct"]
    assert board("check", delivery=back["delivery"], wake=True, parallel=1) == "busy"
    assert board("check", delivery=back["delivery"], wake=True, parallel=16) is True
    board("ack", delivery=back["delivery"], status="wake")
    key = "peer-" + back["delivery"]
    board("update", key=key, messageId=back["delivery"], source="reply", text="should stay private")
    assert "should stay private" not in json.dumps(board("read"))
    finish("Maya", key, back["delivery"])
    cli("Rowan", "dm", post, "Maya", "No wake loop")
    assert not board("inbox")
    assert "No wake loop" in cli("Maya", "home", team["root"])
    cli("Rowan", "dm", post, "Pixel", "Ready")
    assert "Ready" in cli("Pixel", "home", team["root"])
    assert not board("inbox")
    finish("Pixel")
    for n in members[1:]:
        if n not in ("Maya", "Pixel"):
            assert not board("inbox")
            finish(n)
    final, = board("inbox")
    assert final["threadId"] == "Pixel-1" and final["direct"] and "review" in final["text"]
    board("ack", delivery=final["delivery"], status="wake")
    finish("Pixel", "peer-"+final["delivery"], final["delivery"])
    assert not board("inbox")
    board("stop", root=team["root"])
    cli("Maya", "dm", post, "Rowan", "Stopped", reject=True)
    assert not board("inbox")
    # A new task may steer an existing provider run instead of creating one.
    pair = jobs("-2")[:2]
    for w in pair:
        w["messageId"] += "-steer"
    follow = board("post", key="follow", root=board("read")["tasks"][1]["root"],
                   text="Check results", workers=pair, lead="Rowan")
    for w, owner in zip(pair, jobs("-2")):
        board("state", key="follow", messageId=w["messageId"], state="steered", ownerMessageId=owner["messageId"])
    cli("Rowan", "plan", follow["id"], "Maya verifies the result")
    drain()
    for owner in jobs("-2")[:2]:
        board("state", key="other", messageId=owner["messageId"], state="completed")
    review, = [d for d in board("inbox") if d.get("review")]
    assert review["messageId"] == "message-Rowan-2"
    board("stop")
    assert not board("check", delivery=review["delivery"])
    print("PASS lead plan, scoped native worker DMs, restart, stop, bounded wakes and one lead review")


def check_scale():
    def board(op, **values):
        return call(op, repo="scale", **values)
    def admit(*who, key="many"):
        return board("admit", key=key, parallel=2, cancelled=[],
                     pending=["message-" + name for name in who])
    if round_number == 2:
        tasks = board("read")["tasks"]
        assert tasks[-1]["workers"][0]["state"] == "stopped"
        print("PASS shared queue, verified plan, live join, cancellation and restart")
        return
    lead, second, third, fourth, other = [dict(w, state="queued") for w in workers[:5]]
    team = board("post", text="One shared assignment", key="many", lead=lead["name"],
                 workers=[lead, second, third])
    assert admit(*members[:3]) == {lead["messageId"]: "starting"}
    board("state", key="many", messageId=lead["messageId"], state="running")
    assert not admit(*members[1:3])
    path = Path(home) / "Library/Application Support/Relay/SwarmChat" / team["folder"]
    subprocess.check_call([str(path / lead["name"].lower() / "swarmchat"), "plan",
                           team["id"], "Split work"], env=env, stdout=subprocess.DEVNULL)
    assert admit(*members[1:3]) == {second["messageId"]: "starting"}
    before = board("read")["messages"]
    assert board("extend", key="many", workers=[fourth]) == team
    assert board("read")["messages"] == before
    board("post", text="Second assignment", key="other", workers=[other])
    assert not admit(other["name"], key="other")
    assert board("admit", key="many", parallel=2, pending=[third["messageId"]],
                 cancelled=[third["messageId"]]) == {third["messageId"]: "stopped"}
    board("state", key="many", messageId=second["messageId"], state="completed")
    assert admit(*members[2:4]) == {third["messageId"]: "stopped", fourth["messageId"]: "starting"}
    rejected = subprocess.run([str(path / lead["name"].lower() / "swarmchat"), "dm",
                               team["id"], third["name"], "Stopped"], env=env,
                              capture_output=True, timeout=15)
    assert rejected.returncode != 0
    brief = subprocess.check_output([str(path / fourth["name"].lower() / "swarmchat"), "brief",
                                     team["id"]], env=env, text=True)
    assert "One shared assignment" in brief and "Split work" in brief
    board("stop", root=team["root"])


def check_rooms():
    engineering, research = "a"*32, "b"*32
    spaces = [{"id": "", "agents": ["Pixel"]},
              {"id": engineering, "agents": ["Aria", "Milo"], "parallel": 2},
              {"id": research, "agents": ["Jade"], "parallel": 1}]
    # The first named swarm may be archived before its first refresh.
    # General is unchanged, but the client still needs a complete combined page.
    base = call("read", repo="first-swarm", spaces=spaces[:1])
    archived = [spaces[0], dict(spaces[1], agents=[])]
    combined = call("read", repo="first-swarm", spaces=archived, revision=base["revision"])
    assert combined["revision"] != base["revision"]
    assert call("read", repo="first-swarm", spaces=archived, revision=combined["revision"]) is None

    def board(op, **kwargs):
        return call(op, repo="multi", spaces=spaces, **kwargs)
    one = board("post", space=engineering, key="task-a", text="Inspect checkout", workers=[
        {"name": "Aria", "threadId": "a", "messageId": "one", "state": "running"},
        {"name": "Milo", "threadId": "b", "messageId": "two", "state": "running"}],
        repositories=["/repos/web", "/repos/api"])
    two = board("post", space=research, key="task-b", text="Research payments", workers=[
        {"name": "Jade", "threadId": "c", "messageId": "three", "state": "running"}])
    assert one["folder"] != two["folder"]
    result = board("read", activity=True)
    assert {m["space"] for m in result["messages"]} == {engineering, research}
    if round_number == 1:
        board("post", key="follow", space=engineering, root=one["root"],
              text="Also check payments", workers=[])
        board("update", key="task-b", source="first", text="Research complete", messageId="three")
        board("stop", space=engineering)
        assert [w["threadId"] for w in board("recover") if w["state"]=="running"] == ["c"]
        assert not board("recall", space=engineering, roots=[two["root"]],text="research")
        board("state", key="task-b",messageId="three",state="completed")
    view = board("read", activity=True)
    assert board("read", revision=view["revision"]) is None
    assert len(view["messages"]) == 4
    assert all(m["space"]==engineering for m in view["messages"] if m["root"]==one["root"])
    assert next(task for task in view["tasks"] if task["key"]=="task-a")["repositories"]==["/repos/web","/repos/api"]
    assert not call("read", repo="different-project", spaces=spaces)["messages"]
    assert not any(m["root"]==two["root"] for m in board("read",query="checkout",limit=1)["messages"] if m["space"]==engineering)
    if round_number == 2:
        for message in ("one", "two"):
            board("state", key="task-a", messageId=message, state="interrupted")
        for key, space, name in (("parked", engineering, "Aria"), ("ready", research, "Jade")):
            board("post", key=key, space=space, text=key, launch={"workspace": "multi"},
                  workers=[dict(name=name, threadId=key, messageId=key, state="queued")])
        spaces[1]["agents"] = []
        assert board("queued")["key"] == "ready"
        board("stop", threadId="ready", messageId="ready")
        assert not board("queued")
        spaces[1]["agents"] = ["Aria"]
        assert board("queued")["key"] == "parked"
    print("PASS project and swarm isolation, aggregate, reply, stop, saved repositories and history")


def check_operations():
    import sqlite3
    side = "e"*32
    spaces = [{"id":"","agents":["Maya","Rowan"]},{"id":side,"name":"Review Team","agents":["Iris"]}]
    def board(op,**kwargs):
        return call(op,repo="ops",spaces=spaces,**kwargs)
    payload = {"workspace":"/tmp/project", "mixed":["test-a","test-b"],"attachments":[{"data":"fixture"}]}
    if round_number == 1:
        original = board("post",key="issue",text="Two providers",workers=[
            dict(workers[0],state="running",model="one"),
            dict(workers[1],state="queued",model="two",choice={"model":"two"})],launch=payload)
        board("post",key="target",text="Please review",space=side,workers=[
            dict(name="Iris",threadId="test",messageId="other",state="running")])
        directory=Path(home)/"Library/Application Support/Relay/SwarmChat"/original["folder"]
        def cli(*args):
            subprocess.check_call([str(directory/"maya/swarmchat"),args[0],original["id"],*args[1:]],
                                  env=env,stdout=subprocess.DEVNULL,timeout=10)
        cli("share","review_team","Check the release")
        cli("propose","skill","Audit releases","Check the build number.")
        cli("propose","issue","Clean up","Fix tests.")
        assert any("Check the release" in d.get("text","") for d in board("inbox") if d["threadId"]=="test"),board("inbox")
        assert board("read",drafts=True)["drafts"][0]["actor"]=="Maya"
        board("state",key="issue",messageId="message-Maya",state="completed")
        args=dict(key="issue",messageId="message-Maya",events=[{"action":"file_change","detail":"README.md",
            "evidence":{"run":"run1","item":"item1"}}])
        board("trace",**args)
        board("trace",**args)
        for status in ("running", "running", "completed", "completed", "running"):
            board("trace", key="issue", messageId="message-Maya", events=[{
                "action": "command_execution", "detail": "git",
                "evidence": {"run": "run1", "item": "item2", "status": status}}])
        events = [e["evidence"] for e in board("audit")["entries"] if e["action"] == "command_execution"]
        assert [e["status"] for e in events] == ["running", "completed"]
        assert all(e["attempt"] == "issue" for e in events)
        board("post",key="cancel",text="cancel me",launch=payload,workers=[dict(workers[0],threadId="cancel",messageId="cancel",state="queued")])
        board("stop",threadId="cancel")
    data=board("read",drafts=True,activity=True)
    assert sum(m["space"]==side and "Check the release" in m["text"] for m in data["messages"])==1
    transfer, = [e for e in data["activity"] if e["kind"] == "transfer"]
    assert transfer["from"] == "Maya" and transfer["to"] == "@review_team"
    assert len(data["drafts"])==2
    item=board("queued")
    assert item["launch"]==payload and item["workers"][0]["choice"]["model"]=="two"
    assert not board("queued",exclude=["message-Rowan"])
    assert all("choice" not in w for t in data["tasks"] for w in t["workers"])
    if round_number == 2:
        assert board("admit",key="issue",pending=["message-Rowan"],cancelled=[],parallel=2)=={"message-Rowan":"starting"}
        assert not board("queued")
        assert board("audit")["valid"] and board("audit",space=side)["valid"]
        assert len([i for i in board("insights") if i["action"]=="file_change" and i["actor"]=="Maya"])==1
        assert not call("read",repo="unrelated",spaces=spaces,drafts=True)["drafts"]
        directory=Path(home)/"Library/Application Support/Relay/SwarmChat"/item["folder"]
        with sqlite3.connect(directory/"board.sqlite") as db:
            db.execute("UPDATE ledger SET data=replace(data,'README.md','altered') WHERE data LIKE '%README.md%'")
        assert not board("audit",after=0,limit=1)["valid"]
        print("PASS share delivery, draft isolation, queue restore, cancellation and ledger verification")


def check_handoffs():
    import socket
    import sqlite3

    def board(op, **params):
        return call(op, repo="handoffs", **params)

    def launch(key, count=4, root=None):
        return board("post", key=key, root=root, text="Request " + key, goal="setup",
                     lead=members[0] if count > 1 else None,
                     launch={"requireRead": True, "checkout": {"runtimeMode": "full-access"}},
                     workers=[dict(w, state="queued", threadId=key + w["name"],
                                   messageId=key + w["name"]) for w in workers[:count]])

    def task(key, **params):
        return next(t for t in board("read", **params)["tasks"] if t["key"] == key)

    def admit(key, **params):
        return board("admit", key=key, cancelled=[], parallel=4,
                     pending=[key + name for name in members[:4]], **params)

    def finish(key, name="Maya", status="completed", **receipt):
        board("state", key=key, messageId=key + name, state=status, receipt=receipt)

    def blocked(key):
        t = task(key)
        lead, *peers = t["workers"]
        assert t["missingPlan"] and not t.get("planId")
        assert len(peers) == 3 and all(w["state"] == "never_started" for w in peers)
        assert all(w["reason"] == "missing_plan" and "turnState" not in w for w in peers)
        return lead

    if round_number == 2:
        assert blocked("denied")["reason"] == "read_denied"
        assert blocked("legacy")["state"] == "blocked"
        assert task("legacy-steer")["workers"][0]["state"] == "completed"
        assert not board("recover")
        assert not board("queued", agents=[])
        assert board("queued")["key"] == "paused"
        assert admit("paused") == {"pausedMaya": "starting"}
        board("stop", threadId="pausedMaya", messageId="pausedMaya")
        assert board("recover")[0]["state"] == "stopping"
        finish("paused", status="interrupted")
        assert blocked("paused")["turnState"] == "interrupted"
        assert blocked("paused")["stopRequested"]
        assert not board("queued") and not board("recover")
        print("PASS read gate, denied/late plan, never-started peers, per-run stop, steer recovery and pause")
        return

    first = launch("denied")
    folder = Path(home) / "Library/Application Support/Relay/SwarmChat" / first["folder"]
    def cli(name, *args, reject=False):
        result = subprocess.run([str(folder / name.lower() / "swarmchat"), *args],
                                env=env, capture_output=True, text=True, timeout=15)
        assert (result.returncode != 0) == reject, result.stderr
        return result.stdout

    assert [w["name"] for w in board("queued")["workers"]] == ["Maya"]
    assert admit("denied") == {"deniedMaya": "starting"}
    assert not admit("denied").get("deniedRowan")
    assert board("queued") == "waiting"
    # Reporting the failure is not a successful read, even with a normal provider finish.
    board("update", key="denied", messageId="deniedMaya", source="provider-denied",
          text="I could not connect to SwarmChat.")
    finish("denied", run="run-1", provider="codex", resolvedMode="approval-required",
           errorCategory="read_denied", error="Local access denied.")
    lead = blocked("denied")
    assert any(m["id"] == lead["lastPost"] and "could not connect" in m["text"]
               for m in board("read")["messages"])
    assert (lead["state"], lead["turnState"], lead["reason"]) == ("blocked", "completed", "read_denied")
    assert (lead["requestedMode"], lead["resolvedMode"]) == ("full-access", "approval-required")
    assert lead["run"] == "run-1" and lead["provider"] == "codex"
    count = board("audit")["count"]
    finish("denied")
    assert board("audit")["count"] == count
    assert not board("queued") and not board("recover")
    assert not [e for e in board("audit")["entries"] if e["action"] == "failed"]
    assert launch("denied") == first

    # Binding an unused port gives a refusal on some systems and a silent
    # connect timeout on others. Simulate a stalled Home read on both.
    solo = launch("offline", 1)
    admit("offline")
    config = folder / "maya/config.json"
    original = config.read_text()
    with socket.socket() as unavailable:
        unavailable.bind(("127.0.0.1", 0))
        unavailable.listen(1)
        config.write_text(json.dumps({"server": "http://127.0.0.1:" + str(unavailable.getsockname()[1])}))
        try:
            cli("Maya", "home", solo["root"], reject=True)
        finally:
            config.write_text(original)
    finish("offline")
    assert task("offline")["workers"][0]["reason"] == "read_unreachable"

    launch("solo", 1, root=first["root"])
    admit("solo")
    finish("solo")
    assert task("solo")["workers"][0]["reason"] == "read_unconfirmed"
    assert blocked("denied")["error"] == "Local access denied."

    retry = launch("retry", root=first["root"])
    assert admit("retry") == {"retryMaya": "starting"}
    assert not board("stop", threadId="retryMaya", messageId="retryMaya", queuedOnly=True)
    cli("Maya", "plan", retry["id"], "Not read yet", reject=True)
    assert "Request retry" in cli("Maya", "home", retry["root"])
    assert task("retry")["workers"][0]["readAt"]
    assert board("queued") == "waiting"
    cli("Maya", "plan", retry["id"], "Rowan tests, Pixel reviews, Scout checks.")
    finish("retry", errorCategory="read_denied")
    assert task("retry")["planId"]
    assert set(board("admit", key="retry", cancelled=[], parallel=4,
                     pending=["retry" + n for n in members[1:4]]).values()) == {"starting"}
    for name in members[1:4]:
        assert "Request retry" in cli(name, "brief", retry["id"])
        finish("retry", name)
    assert all(w["readAt"] and w["state"] == "completed" for w in task("retry")["workers"])
    assert blocked("denied")["state"] == "blocked"
    assert not board("queued")
    evidence = [e["evidence"] for e in board("audit")["entries"] if e["action"] == "board_read"]
    assert len(evidence) == 4 and all(e["attempt"] == "retry" for e in evidence)

    native = launch("relay", count=2)
    def packet(who):
        return board("briefing", key="relay", messageId="relay"+who, threadId="relay"+who)

    def update(who, source, text):
        board("update", key="relay", messageId="relay"+who, threadId="relay"+who,
              source=source, text=text)

    assert packet("Maya") is None
    assert admit("relay") == {"relayMaya": "starting"}
    assert packet("Maya")["request"] == "Request relay"
    assert packet("Rowan") is None
    assert not task("relay")["workers"][0].get("readAt")
    update("Maya", "bad-id", "Team plan deadbeef:0\nOther post")
    assert not task("relay").get("planId") and not task("relay")["workers"][0].get("readAt")
    plan = "Team plan " + native["id"] + "\nMaya checks code. Rowan checks tests."
    update("Maya", "native-plan", plan)
    update("Maya", "native-plan", plan)
    assert task("relay")["planId"] and task("relay")["workers"][0]["readAt"]
    assert admit("relay")["relayRowan"] == "starting"
    assert "Rowan checks tests" in packet("Rowan")["plan"]
    update("Rowan", "native-confirm", "Home " + native["id"] + "\nChecking tests.")
    finish("relay")
    finish("relay", "Rowan")
    assert all(w["readAt"] and w["state"] == "completed" for w in task("relay")["workers"])
    assert packet("Rowan") is None
    rows = [m for m in board("read")["messages"] if m["root"] == native["root"]]
    assert sum(m["text"].startswith("Team plan\n") for m in rows) == 1
    assert any(m["text"] == "Checking tests." for m in rows)
    print("PASS native Home acknowledgements, stale post refusal, one lead plan and worker briefing")

    launch("no-plan")
    assert admit("no-plan") == {"no-planMaya": "starting"}
    cli("Maya", "home", task("no-plan")["root"])
    finish("no-plan")
    assert blocked("no-plan")["reason"] == "missing_plan"

    def follow(key, thread, root=None, owner=None):
        t = board("post", key=key, root=root, text=key, workers=[
            dict(name="Maya", threadId=thread, messageId=key, state="running")])
        if owner:
            board("state", key=key, messageId=key, state="steered", ownerMessageId=owner)
        return t["root"]

    for owner in ("normal", "cancel"):
        root = follow(owner, owner)
        follow(owner + "-one", owner, root, owner)
        follow(owner + "-two", owner, root, owner)
        if owner == "cancel":
            board("stop", threadId=owner, messageId=owner + "-one")
            recovery, = board("recover")
            assert recovery["state"] == "stopping" and recovery["messageId"] == owner
        status = "completed" if owner == "normal" else "interrupted"
        board("state", key=owner, messageId=owner, state=status)
        for key in (owner, owner + "-one", owner + "-two"):
            assert task(key)["workers"][0]["state"] == status
    follow("new", "cancel", root)
    board("stop", threadId="cancel", messageId="cancel-one")
    assert task("new")["workers"][0]["state"] == "running"
    board("state", key="new", messageId="new", state="completed")

    launch("paused")
    assert not board("queued", agents=[])
    assert not admit("paused", agents=members[1:])
    assert all(w["reason"] == "paused" for w in task("paused", agents=[])["workers"])
    launch("other", 1)
    assert board("queued", exclude=["pausedMaya"])["key"] == "other"
    board("wait", key="other", messageId="otherMaya", reason="permission")
    assert task("other")["workers"][0]["deniedMode"] == "full-access"
    board("wait", key="other", messageId="otherMaya", reason="no_provider")
    revision = board("read")["revision"]
    board("wait", key="other", messageId="otherMaya", reason="no_provider")
    assert board("read", revision=revision) is None
    assert admit("other", agents=[], draining=["Maya"]) == {"otherMaya": "starting"}
    assert not admit("paused", limits={"Maya": 1})
    assert task("paused", limits={"Maya": 1})["workers"][0]["reason"] == "capacity"
    finish("other")

    # Reopen actual Build 17 row shapes, including a stranded middle steer.
    with sqlite3.connect(folder / "board.sqlite") as db:
        legacy = dict(task("no-plan"), key="legacy")
        for i, w in enumerate(legacy["workers"]):
            w.pop("turnState", None)
            w.pop("reason", None)
            w.update(threadId="old-" + w["name"], messageId="old-" + w["name"],
                     state="failed" if i else "completed")
        dangling = dict(task("normal-one"), key="legacy-steer")
        dangling["workers"][0].update(messageId="old-steer", state="steered")
        for old in (legacy, dangling):
            db.execute("INSERT INTO tasks VALUES (?,?)", (old["key"], json.dumps(old)))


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
            page = call("map")
            upstream = (host.parent / "swarmchat/page/app.js").read_text(encoding="utf-8")
            assert upstream[upstream.index("function layoutWorker()"):upstream.index("// An agent picked on the map:")] in page
            assert "function boot(" not in page and "fetch(" not in page and "localStorage" not in page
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
            pending_dm = check_team()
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
                events = call("read", activity=True)["activity"]
                assert [(e["kind"], e["to"]) for e in events if e["from"] == "Maya"] == [
                    ("reply", "Karan"), ("mention", "Rowan")]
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
                for n in range(7):
                    key = f"page-{n}"
                    post = call("post", key=key, text=key, workers=[
                        dict(name="Maya", threadId=key, messageId=key, state="completed")])
                    if not n:
                        anchor = post["root"]
                last = call("read", limit=1, activity=True)
                assert all(len(last[k]) == 1 for k in ("messages", "tasks", "activity"))
                older = call("read", limit=1, include=[anchor], activity=True)
                assert all([m["root"] for m in older[k]] == [anchor, post["root"]]
                           for k in ("messages", "tasks", "activity"))
            check_scale()
            check_rooms()
            check_operations()
            check_handoffs()
        finally:
            proc.stdin.close()
            assert proc.wait(timeout=15) == 0
print("PASS SwarmChat broadcast, threaded peer exchange, separate updates, restart and project isolation")
