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
        active = board("post",key="target",text="Please review",space=side,workers=[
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
        board("post",key="cancel",text="cancel me",launch=payload,workers=[dict(workers[0],threadId="cancel",messageId="cancel",state="queued")])
        board("stop",threadId="cancel")
    data=board("read",drafts=True)
    assert sum(m["space"]==side and "Check the release" in m["text"] for m in data["messages"])==1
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
            check_scale()
            check_rooms()
            check_operations()
        finally:
            proc.stdin.close()
            assert proc.wait(timeout=15) == 0
print("PASS SwarmChat broadcast, threaded peer exchange, separate updates, restart and project isolation")
