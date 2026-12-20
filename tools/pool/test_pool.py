import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import pool


class Pool(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(self.home), "USERPROFILE": str(self.home),
            "GIT_CONFIG_GLOBAL": str(self.home / ".gitconfig"),
        }))
        self.repo = self.home / "project"
        self.repo.mkdir()
        self.remote = str(self.home / "origin.git")
        self.git("init", "-q", "-b", "main")
        self.git("config", "--global", "user.name", "Example")
        self.git("config", "--global", "user.email", "dev@example.com")
        self.git("init", "--bare", self.remote)
        self.git("remote", "add", "origin", self.remote)
        self.base = self.commit("main", "base")
        self.git("switch", "-c", "topic")
        self.head = self.commit("topic", "change")
        self.config = self.home / "pool.json"
        self.cfg = dict(repo=self.remote, base="main", steps=[[sys.executable, "-c",
            "from pathlib import Path; assert Path('data').read_text() == 'change'"]],
            limits=dict(job_gib=.2, reserve_gib=.01, disk_gib=.01, max_cpu=100, seconds=10))
        self.config.write_text(json.dumps(self.cfg))

    def git(self, *args):
        return pool.git(self.repo, *args)

    def commit(self, branch, content):
        (self.repo / "data").write_text(content)
        self.git("add", "data")
        self.git("commit", "-qm", content)
        self.git("push", "origin", branch)
        return self.git("rev-parse", "HEAD")

    def cli(self, *args):
        with patch.object(sys, "argv", ["pool.py", "--config", str(self.config), *args]):
            pool.main()

    def test_queue_and_exact_merge(self):
        self.cli("queue", "topic")
        self.cli("night")
        self.assertEqual(pool.tips(self.cfg, "topic")[0], self.base)
        with self.assertRaises(ValueError):
            self.cli("night", "--merge")
        self.config.write_text(json.dumps(self.cfg | {"allow_merge": True}))
        out = io.StringIO()
        with patch("pool.datetime.datetime") as clock, contextlib.redirect_stdout(out):
            clock.now.return_value.hour = 2
            self.cli("night", "--merge")
            self.cli("status")
        merged = pool.tips(self.cfg, "topic")[0]
        self.assertIn("local " + merged, out.getvalue())
        self.assertIn('"jobs": []', out.getvalue())
        self.assertEqual(pool.git(self.remote, "show", "-s", "--format=%P", merged), self.base + " " + self.head)
        self.assertTrue(pool.check(self.cfg, "topic", self.head, False))

    def test_stale_and_red_never_push(self):
        self.cli("queue", "topic")
        new = self.commit("topic", "wrong")
        with self.assertRaisesRegex(RuntimeError, "moved"):
            pool.check(self.cfg, "topic", self.head, True)
        with self.assertRaisesRegex(RuntimeError, "exited"):
            pool.check(self.cfg, "topic", new, True)
        self.assertEqual(pool.tips(self.cfg, "topic")[0], self.base)
        self.cli("remove", "topic")

    def test_recheck_after_worker(self):
        def change(host, job):
            self.commit("topic", "later")
            return {"passed": job["candidate"]}
        with patch("pool.rank", return_value=[("local", {}, True)]), patch("pool.request", change):
            with self.assertRaisesRegex(RuntimeError, "changed"):
                pool.check(self.cfg, "topic", self.head, True)
        self.assertEqual(pool.tips(self.cfg, "topic")[0], self.base)

    def test_ci_cache_uses_both_refs_and_config(self):
        with patch("pool.check") as check:
            self.cli("ci", "topic")
            self.cli("ci", "topic")
            self.assertEqual(check.call_count, 1)
            self.config.write_text(json.dumps(self.cfg | {"steps": [["node", "--help"]]}))
            self.cli("ci", "topic")
            self.git("switch", "main")
            self.commit("main", "next")
            self.cli("ci", "topic")
            self.assertEqual(check.call_count, 3)

    def test_conflict_never_starts_gate(self):
        self.git("switch", "main")
        self.commit("main", "conflict")
        with patch("pool.rank") as rank, self.assertRaises(RuntimeError):
            pool.check(self.cfg, "topic", self.head, False)
        rank.assert_not_called()

    def test_worker_protocol(self):
        p = subprocess.run([sys.executable, "-B", pool.__file__, "worker"], input=b"null",
                           capture_output=True, check=True)
        self.assertIn("cpu", json.loads(p.stdout))

    def test_dashboard_sampling_does_not_block_admission(self):
        path = self.home / ".workflow-tools" / "worker.lock.db"
        sample = dict(cpu=10, ram=16, disk=20)

        def sample_during_admission():
            with pool.lock(path):
                return sample

        with patch("pool.resources.probe", side_effect=sample_during_admission):
            self.assertEqual(pool.worker(None), sample)
        with pool.lock(path):
            self.assertFalse(pool.rank(self.cfg)[0][2])

    def test_approved_config_and_local_only(self):
        digest = hashlib.sha256(self.config.read_bytes()).hexdigest()
        self.config.write_text(json.dumps(self.cfg | {"hosts": ["builder"]}))
        with patch("pool.rank") as rank:
            with self.assertRaisesRegex(ValueError, "changed"):
                self.cli("--digest", digest, "dashboard")
            with self.assertRaisesRegex(ValueError, "remote workers"):
                self.cli("--local-only", "dashboard")
            rank.assert_not_called()

    def test_worker_requires_verified_host(self):
        with patch("pool.subprocess.run", return_value=subprocess.CompletedProcess([], 0, b"{}")) as run:
            pool.request("builder")
            command = run.call_args.args[0]
            self.assertIn("StrictHostKeyChecking=yes", command)
            self.assertIn("ClearAllForwardings=yes", command)

    def test_selection(self):
        def probe(host):
            if host == "offline":
                raise OSError("offline")
            return dict(ram=10 if host == "fast" else 7, cpu=99 if host == "busy" else 20, disk=9)
        with patch("pool.request", probe):
            rows = pool.rank({"hosts": ["offline", "busy", "local", "fast"]})
        self.assertEqual([host for host, _, ok in rows if ok], ["fast", "local"])
        with self.assertRaises(ValueError):
            pool.validate(self.cfg | {"hosts": ["-bad"]})
