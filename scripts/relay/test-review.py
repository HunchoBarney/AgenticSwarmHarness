"""Git review and sandbox receipt regressions. No network, provider or live profile."""
from contextlib import chdir
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import integration
import operations
import runner


def git(path, *args):
    return subprocess.check_output(["git", "-C", str(path), *args], text=True, timeout=10).strip()


def edit(path, filename, content):
    (path / filename).write_text(content + "\n")
    git(path, "add", filename)
    git(path, "commit", "-qm", filename)


class Reviews(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.home = Path(tmp).resolve()
        self.enterContext(patch.dict(os.environ, HOME=tmp, GIT_CONFIG_NOSYSTEM="1"))
        self.db = sqlite3.connect(self.home / "test.sqlite", isolation_level=None)
        self.addCleanup(self.db.close)
        operations.init(self.db)
        self.project = self.home / "repo"
        self.worker = self.home / "linked worktree"
        self.project.mkdir()
        git(self.project, "init", "-qb", "main")
        git(self.project, "config", "user.name", "Test")
        git(self.project, "config", "user.email", "test@localhost")
        edit(self.project, "base", "original")
        git(self.project, "worktree", "add", "-qb", "worker", str(self.worker))
        edit(self.worker, "first.txt", "first")

    def review(self, op="review", **kwargs):
        return integration.review(self.db, dict(op=op, project=str(self.project), root="topic",
                                                paths=[str(self.worker)], **kwargs))

    def verify(self, commit, command):
        checkout = self.home / "verify"
        if not checkout.exists():
            git(self.project, "worktree", "add", "-q", "--detach", str(checkout), commit)
        with chdir(checkout):
            return integration.verify(self.db, "agent", commit, command)

    def test_new_commit_after_apply_has_its_own_diff_and_checks(self):
        first = self.review()["commit"]
        self.assertFalse(self.review("apply", commit=first)["ready"])
        self.assertEqual(self.verify(first, "test -f missing"), 1)
        failed = self.review()["tests"]
        self.assertEqual(failed["status"], "fail")
        self.assertFalse(self.review("apply", commit=first, override=True)["ready"])
        self.assertEqual(self.verify(first, "test -f first.txt"), 0)
        self.assertFalse(self.review("apply", commit=first, testId=failed["id"])["ready"])
        applied = self.review("apply", commit=first, testId=self.review()["tests"]["id"])
        self.assertTrue(applied["applied"])
        self.assertEqual(applied["tests"]["commit"], first)
        self.assertEqual(applied["tests"]["exit"], 0)
        self.assertFalse(applied["override"])
        self.assertEqual(self.review()["commit"], first)

        edit(self.worker, "second.txt", "second")
        latest = self.review()
        self.assertEqual(latest["files"], ["second.txt"])
        self.assertIn("+second", latest["patch"])
        self.assertNotIn("first.txt", latest["patch"])
        self.assertEqual(latest["base"], first)
        self.assertEqual(latest["tests"], {"status": "untested"})
        self.assertFalse(latest["applied"])
        self.assertEqual(latest["previous"], first)
        self.assertEqual(self.review()["commit"], latest["commit"])
        saved = self.review(historyCommit=first)
        self.assertTrue(saved["canUndo"])
        self.assertEqual(saved["next"], latest["commit"])
        self.assertEqual(saved["tests"]["status"], "pass")
        self.assertIn("+first", saved["patch"])
        self.assertFalse(self.review("apply", commit=first, override=True)["ready"])
        self.assertFalse(self.review("apply", commit=latest["commit"])["ready"])
        self.assertTrue(self.review("apply", commit=latest["commit"], override=True)["override"])
        self.assertFalse(self.review("undo", commit=first)["ready"])
        self.assertTrue(self.review("undo", commit=latest["commit"])["undone"])
        self.assertTrue((self.project / "first.txt").exists())
        self.assertFalse((self.project / "second.txt").exists())
        self.assertTrue(self.review(historyCommit=latest["commit"])["reverted"])
        self.assertTrue(operations.audit(self.db)["valid"])

    def test_saved_review_undo_rechecks_checkout_even_after_new_preview(self):
        first = self.review()["commit"]
        self.assertTrue(self.review("apply", commit=first, override=True)["ready"])
        pending = self.worker / "pending"
        pending.write_text("unsaved")
        self.assertFalse(self.review()["ready"])
        pending.unlink()
        edit(self.worker, "second.txt", "second")
        self.assertTrue(self.review()["ready"])
        (self.project / "base").write_text("dirty")
        self.assertFalse(self.review("undo", commit=first)["ready"])
        (self.project / "base").write_text("original\n")
        self.assertTrue(self.review("undo", commit=first)["undone"])
        self.assertFalse((self.project / "first.txt").exists())

    def test_previous_build_review_migrates_without_hiding_changes(self):
        first = self.review()
        self.review("apply", commit=first["commit"], override=True)
        data = {k: first[k] for k in ("commit", "base", "heads", "ready", "summary", "files", "branch", "project")}
        self.db.execute("CREATE TABLE reviews(root TEXT PRIMARY KEY, data TEXT)")
        self.db.execute("INSERT INTO reviews VALUES ('topic', ?)", (json.dumps(dict(data, applied=True)),))
        self.db.execute("DROP TABLE review_history")
        self.assertEqual(self.review()["commit"], first["commit"])
        edit(self.worker, "second.txt", "second")
        self.assertEqual(self.review()["files"], ["second.txt"])
        self.assertEqual(self.review(historyCommit=first["commit"])["files"], ["first.txt"])

    def test_verify_missing_command_dirty_checkout_and_moved_heads(self):
        commit = self.review()["commit"]
        self.assertNotEqual(self.verify(commit, "exit 127"), 0)
        self.assertEqual(self.review()["tests"]["status"], "untested")
        self.assertNotEqual(self.verify(commit, "echo changed > first.txt"), 0)
        self.assertEqual(self.review()["tests"]["status"], "untested")
        edit(self.worker, "second.txt", "second")
        self.assertFalse(self.review("apply", commit=commit, override=True)["ready"])
        second = self.review()["commit"]
        self.assertNotEqual(self.verify(second, "true"), 0)
        self.assertEqual(self.review()["tests"]["status"], "untested")
        edit(self.project, "base", "target")
        edit(self.worker, "base", "source")
        self.assertFalse(self.review()["ready"])
        self.assertEqual((self.project / "base").read_text(), "target\n")
        self.assertEqual(self.review(historyCommit=second)["commit"], second)

    def fake_sandbox(self):
        # Run both vendor command shapes against a disposable local directory.
        cli = self.home / "sandbox"
        cli.write_text(f"#!{sys.executable}\n" + r"""
import os, shutil, sys
args = sys.argv[1:]
if args[0] == 'sandbox':
    args = args[1:]
if args[0] in ('get', 'info'):
    sys.exit(0)
if args[0] in ('cp', 'scp'):
    archive = os.environ['HOME'] + '/' + os.path.basename(args[2])
    shutil.copyfile(args[1], archive)
    if os.environ.get('REMOTE_STOP'):
        open(archive[:-4] + '.stop', 'w').close()
    sys.exit(0)
assert args[0] == 'exec'
if os.environ.get('EMPTY_RESULT'):
    sys.exit(0)
script = args[-1].replace('/tmp/relay-', os.environ['HOME'] + '/relay-')
os.execl('/bin/sh', 'sh', '-c', script)
""")
        cli.chmod(0o700)
        self.enterContext(patch.object(runner, "executable", return_value=str(cli)))
        self.db.execute("CREATE TABLE cursors(thread TEXT, stopped INTEGER)")
        self.db.execute("INSERT INTO cursors VALUES ('thread',0)")
        self.db.execute("CREATE TABLE seats(thread TEXT, post TEXT)")
        self.db.execute("INSERT INTO seats VALUES ('thread','task')")

    def execute(self, command, provider="boat"):
        with chdir(self.worker):
            code = runner.execute(self.db, "agent", "topic", "thread", (provider, "sandbox"),
                                  command, [str(self.project)], "task")
        event = operations.audit(self.db)["entries"][-1]
        self.assertEqual(event["action"], "remote exit")
        return code, event["evidence"]

    def test_remote_archive_exclusions_and_receipts(self):
        self.fake_sandbox()
        self.assertEqual(runner.probe("boat", "sandbox"), "metadata")
        edit(self.worker, ".env.local", "do not upload")
        edit(self.worker, ".gitattributes", "base export-ignore")
        (self.worker / "link").symlink_to("first.txt")
        git(self.worker, "add", "link")
        git(self.worker, "commit", "-qm", "link")
        (self.worker / "dirty").write_text("uncommitted")
        code, receipt = self.execute("true")
        self.assertNotEqual(code, 0)
        self.assertEqual(receipt["status"], "untested")
        self.assertEqual(receipt["dirty"], ["dirty"])
        self.assertEqual(operations.audit(self.db)["count"], 1)
        (self.worker / "dirty").unlink()
        code, receipt = self.execute("test -f first.txt && test ! -e .env.local && test ! -e link && test ! -e base")
        self.assertEqual(code, 0)
        self.assertEqual(receipt["commit"], git(self.worker, "rev-parse", "HEAD"))
        self.assertEqual(receipt["excluded"], [".env.local", "base", "link"])
        self.assertEqual(receipt["status"], "pass")
        code, receipt = self.execute("exit 7", "daytona")
        self.assertEqual(code, 7)
        self.assertEqual(receipt["status"], "fail")
        self.assertEqual(receipt["cliExit"], 0)
        with patch.dict(os.environ, EMPTY_RESULT="1"):
            code, receipt = self.execute("true")
        self.assertNotEqual(code, 0)
        self.assertEqual(receipt["status"], "untested")
        self.assertNotIn("exit", receipt)

    def test_remote_stop_does_not_imply_a_pass_or_confirmed_exit(self):
        self.fake_sandbox()
        self.db.execute("UPDATE cursors SET stopped=1")
        code, receipt = self.execute("true")
        self.assertNotEqual(code, 0)
        self.assertEqual(receipt["status"], "untested")
        self.assertEqual(operations.audit(self.db)["count"], 1)
        self.db.execute("UPDATE cursors SET stopped=0")
        self.db.execute("UPDATE seats SET post='retry'")
        self.assertNotEqual(self.execute("true")[0], 0)
        self.db.execute("UPDATE seats SET post='task'")
        with patch.object(runner, "run_cli", side_effect=[0, ValueError("Assignment stopped.")]), \
                patch.object(runner, "remote_result", return_value=b""):
            code, receipt = self.execute("true")
        self.assertNotEqual(code, 0)
        self.assertEqual(receipt["status"], "untested")
        self.assertEqual(receipt["remoteStop"], "unconfirmed")
        with patch.dict(os.environ, REMOTE_STOP="1"):
            code, receipt = self.execute("true")
        self.assertNotEqual(code, 0)
        self.assertEqual(receipt["status"], "untested")
        self.assertEqual(receipt["remoteStop"], "command skipped before start")


if __name__ == "__main__":
    unittest.main()
