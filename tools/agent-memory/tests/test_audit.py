import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class AuditTest(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("AGENT_MEMORY_ONLY_ROOTS", None)
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.claude_dir = self.home / "claude" / "proj"
        self.claude_dir.mkdir(parents=True)
        os.environ["AGENT_MEMORY_DB"] = str(self.home / "audit.db")
        os.environ["AGENT_MEMORY_EXTRA_ROOTS"] = f"claude={self.home / 'claude'}"
        os.environ["CODEX_HOME"] = str(self.home / "nocodex")
        os.environ["CLAUDE_CONFIG_DIR"] = str(self.home / "noclaude")
        os.environ["USERPROFILE"] = os.environ["HOME"] = str(self.home)
        from agent_memory import audit, server, store
        self.store = store
        self.audit = audit
        self.server = server
        self.conn = store.connect()

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def _insert_session(self, sid, source, events):
        self.conn.execute(
            "INSERT INTO sessions(id, source, cwd, title, started, ended, n_events, file) VALUES (?,?,?,?,?,?,?,?)",
            (sid, source, "C:\\proj\\app", f"title-{sid}", events[0][0], events[-1][0], len(events), f"{sid}.jsonl"),
        )
        rows = [
            (sid, idx, ts, role, kind, tool, text, f"{sid}.jsonl", idx * 10, f"{sid}-{idx}")
            for idx, (ts, role, kind, tool, text) in enumerate(events)
        ]
        self.conn.executemany(
            "INSERT INTO events(session_id, turn, ts, role, kind, tool, text, file, line_offset, line_uid) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            rows,
        )

    def test_audit_empty_db(self):
        report = self.audit.audit(self.conn, since="2026-12-01")
        self.assertEqual(report["sessions"]["total"], 0)
        self.assertIsNone(report["api_usage"])
        self.assertEqual(report["cold_resumes"]["user"]["over_long_gap"], 0)
        self.assertEqual(report["cold_resumes"]["tool"]["over_short_gap"], 0)
        self.assertEqual(report["top_tools"], [])
        text = self.audit.format_report(report)
        self.assertIn("Transcript scorecard", text)

    def test_audit_counts_bloat_cold_resumes_and_top_tools(self):
        big_output = "x" * 420_000
        huge_output = "y" * 700_000
        self._insert_session(
            "sess-heavy",
            "claude",
            [
                ("2026-12-10T10:00:00Z", "user", "text", None, "start task"),
                ("2026-12-10T10:01:00Z", "assistant", "tool_use", "Bash", "npm test"),
                ("2026-12-10T10:02:00Z", "tool", "tool_result", None, big_output),
                ("2026-12-10T10:03:00Z", "assistant", "tool_use", "Read", "big.ts"),
                ("2026-12-10T10:10:00Z", "tool", "tool_result", None, huge_output),
                ("2026-12-10T10:35:00Z", "user", "text", None, "continue after break"),
            ],
        )
        self._insert_session(
            "sess-small",
            "codex",
            [
                ("2026-12-10T11:00:00Z", "user", "text", None, "quick fix"),
                ("2026-12-10T11:01:00Z", "assistant", "tool_use", "exec", "git status"),
                ("2026-12-10T11:01:05Z", "tool", "tool_result", None, "clean"),
            ],
        )
        self._insert_session(
            "sess-old",
            "claude",
            [
                ("2026-11-01T10:00:00Z", "user", "text", None, "z" * 500_000),
            ],
        )

        report = self.audit.audit(self.conn, since="2026-12-01")
        self.assertEqual(report["sessions"]["total"], 2)
        self.assertEqual(report["sessions"]["over_large"], 1)
        self.assertEqual(report["sessions"]["over_huge"], 1)
        self.assertEqual(report["cold_resumes"]["tool"]["over_short_gap"], 1)
        self.assertEqual(report["cold_resumes"]["tool"]["over_long_gap"], 0)
        self.assertEqual(report["cold_resumes"]["user"]["over_short_gap"], 1)
        self.assertEqual(report["cold_resumes"]["user"]["over_long_gap"], 1)
        self.assertEqual(report["cold_resumes"]["user"]["sessions_over_long_gap"], 1)
        self.assertEqual([t["tool"] for t in report["top_tools"]], ["Read", "Bash", "exec"])
        self.assertEqual(report["heaviest_sessions"][0]["session_id"], "sess-heavy")

    def test_real_usage_compactions_tool_errors_and_t3_pointer_extraction(self):
        lines = [
            {
                "type": "user",
                "uuid": "u1",
                "timestamp": "2026-12-15T10:00:00Z",
                "cwd": "C:\\proj\\app",
                "message": {"role": "user", "content": "[T3 Code: the agent sent this]\n\nFix the retry loop in worker.ts"},
            },
            {
                "type": "assistant",
                "uuid": "a1-part1",
                "timestamp": "2026-12-15T10:00:05Z",
                "message": {
                    "id": "msg_1",
                    "role": "assistant",
                    "model": "example-model",
                    "usage": {"input_tokens": 10, "cache_creation_input_tokens": 60000, "cache_read_input_tokens": 0, "output_tokens": 50},
                    "content": [{"type": "thinking", "thinking": "checking"}],
                },
            },
            {
                "type": "assistant",
                "uuid": "a1-part2",
                "timestamp": "2026-12-15T10:00:06Z",
                "message": {
                    "id": "msg_1",
                    "role": "assistant",
                    "model": "example-model",
                    "usage": {"input_tokens": 10, "cache_creation_input_tokens": 60000, "cache_read_input_tokens": 0, "output_tokens": 220},
                    "content": [{"type": "tool_use", "id": "tu_1", "name": "Bash", "input": {"command": "npm test"}}],
                },
            },
            {
                "type": "user",
                "uuid": "u2",
                "timestamp": "2026-12-15T10:00:10Z",
                "message": {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": "tu_1", "is_error": True, "content": "Exit code 1"}],
                },
            },
            {
                "type": "assistant",
                "uuid": "a2",
                "timestamp": "2026-12-15T10:20:00Z",
                "message": {
                    "id": "msg_2",
                    "role": "assistant",
                    "model": "example-model",
                    "usage": {"input_tokens": 5, "cache_creation_input_tokens": 210000, "cache_read_input_tokens": 0, "output_tokens": 100},
                    "content": [{"type": "tool_use", "id": "tu_2", "name": "Bash", "input": {"command": "npm test"}}],
                },
            },
            {
                "type": "user",
                "uuid": "u3",
                "timestamp": "2026-12-15T10:20:05Z",
                "message": {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": "tu_2", "is_error": False, "content": "All passed"}],
                },
            },
            {
                "type": "system",
                "subtype": "compact_boundary",
                "uuid": "cb_1",
                "timestamp": "2026-12-15T10:25:00Z",
                "compactMetadata": {"trigger": "auto", "preTokens": 245000, "postTokens": 21000, "durationMs": 14000},
            },
        ]
        f = self.claude_dir / "sess-real.jsonl"
        f.write_text("".join(json.dumps(x) + "\n" for x in lines), encoding="utf-8")
        self.store.ingest(self.conn)

        ptr = self.conn.execute("SELECT label FROM pointers WHERE session_id='sess-real' AND kind='session'").fetchone()
        self.assertIsNotNone(ptr)
        self.assertIn("asked: Fix the retry loop in worker.ts", ptr["label"])

        report = self.audit.audit(self.conn, since="2026-12-01")
        api = report["api_usage"]
        self.assertIsNotNone(api)
        self.assertEqual(api["calls"], 2)
        self.assertEqual(api["startup_tokens_median"], 60010)
        self.assertEqual(api["calls_over_200k"], 1)
        self.assertEqual(api["cold_cache_writes_over_50k"], 1)
        self.assertEqual(api["cold_cache_write_tokens"], 210000)
        self.assertEqual(api["compactions"], 1)
        self.assertEqual(api["compaction_pre_tokens_median"], 245000)
        self.assertEqual(api["real_tool_errors"]["total"], 2)
        self.assertEqual(api["real_tool_errors"]["errors"], 1)
        self.assertEqual(api["real_tool_errors"]["by_tool"][0]["tool"], "Bash")
        self.assertIn("Real API usage", self.audit.format_report(report))

        bf = self.store.backfill_usage(self.conn, days=30)
        self.assertEqual(bf["files_scanned"], 1)
        self.assertEqual(self.conn.execute("SELECT count(*) FROM api_calls").fetchone()[0], 2)

    def test_usage_ranks_whole_sessions_and_splits_off_compaction_rebuilds(self):
        calls = [
            ("a1", "sess-a", "2026-11-20T09:00:00Z", 0, 30000),
            ("a2", "sess-a", "2026-12-05T09:00:00Z", 80000, 150000),
            ("b1", "sess-b", "2026-12-05T10:00:00Z", 20000, 20000),
            ("b2", "sess-b", "2026-12-05T10:31:00Z", 60000, 61000),
            ("b3", "sess-b", "2026-12-05T11:00:00Z", 70000, 90000),
        ]
        self.conn.executemany(
            "INSERT INTO api_calls(message_id, session_id, ts, cache_write_tokens, total_input_tokens) VALUES (?,?,?,?,?)",
            calls,
        )
        self.conn.execute(
            "INSERT INTO compactions(session_id, ts, trigger, pre_tokens, post_tokens, duration_ms, line_uid) "
            "VALUES ('sess-b', '2026-12-05T10:30:00Z', 'auto', 240000, 20000, 9000, 'cb-b')"
        )
        api = self.audit.audit(self.conn, since="2026-12-01")["api_usage"]
        self.assertEqual(api["startup_sessions"], 1)
        self.assertEqual(api["startup_tokens_median"], 20000)
        self.assertEqual(api["cold_cache_writes_over_50k"], 2)
        self.assertEqual(api["cold_cache_write_tokens"], 150000)
        self.assertEqual(api["post_compaction_cache_writes"], 1)
        self.assertEqual(api["post_compaction_cache_write_tokens"], 60000)
        text = self.audit.format_report(self.audit.audit(self.conn, since="2026-12-01"))
        self.assertIn("Cache rebuilds right after a compaction: 1 calls", text)
    def test_query_tool_lists_every_table_with_its_columns(self):
        desc = next(t["description"] for t in self.server.TOOLS if t["name"] == "memory_query")
        internal = {"files", "meta"}
        names = [r[0] for r in self.conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        fts = [n for n in names if n.endswith("_fts")]
        for name in names:
            if name in internal or any(name.startswith(f + "_") for f in fts):
                continue
            cols = ", ".join(r[1] for r in self.conn.execute(f"PRAGMA table_info({name})"))
            self.assertIn(f"{name}({cols})", desc, f"add {name}({cols}) to the memory_query description in server.py")

    def test_checkpoint_and_lock_free_readonly_calls(self):
        self._insert_session(
            "sess-lock",
            "claude",
            [("2026-12-12T10:00:00Z", "user", "text", None, "hello")],
        )
        cp = self.store.checkpoint(self.conn, "TRUNCATE")
        self.assertEqual(cp["busy"], 0)
        limit = self.conn.execute("PRAGMA journal_size_limit").fetchone()[0]
        self.assertEqual(limit, self.store.WAL_LIMIT_BYTES)

        mem = self.server.Memory(background_ingest=False)
        try:
            done = threading.Event()
            result = {}
            mem.lock.acquire()
            try:
                def run_ro():
                    result["describe"] = mem.call("memory_describe", {})
                    result["audit"] = mem.call("memory_audit", {"since": "2026-12-01"})
                    done.set()

                t = threading.Thread(target=run_ro)
                t.start()
                self.assertTrue(done.wait(timeout=5.0), "read-only MCP calls blocked on mem.lock")
                t.join()
            finally:
                mem.lock.release()
            self.assertEqual(result["describe"]["events"], 1)
            self.assertEqual(result["audit"]["sessions"]["total"], 1)
        finally:
            mem.conn.close()

    def test_cli_and_mcp_audit(self):
        self._insert_session(
            "sess-cli",
            "claude",
            [
                ("2026-12-12T10:00:00Z", "user", "text", None, "run check"),
                ("2026-12-12T10:00:10Z", "assistant", "tool_use", "Bash", "pytest"),
                ("2026-12-12T10:00:20Z", "tool", "tool_result", None, "ok" * 1000),
            ],
        )
        env = dict(os.environ, PYTHONPATH=str(ROOT))
        res_json = subprocess.run(
            [sys.executable, "-m", "agent_memory", "audit", "--since", "2026-12-01", "--json"],
            capture_output=True, text=True, encoding="utf-8", env=env, timeout=30,
        )
        self.assertEqual(res_json.returncode, 0, res_json.stderr)
        data = json.loads(res_json.stdout)
        self.assertEqual(data["sessions"]["total"], 1)
        self.assertEqual(data["top_tools"][0]["tool"], "Bash")

        res_text = subprocess.run(
            [sys.executable, "-m", "agent_memory", "audit", "--since", "2026-12-01"],
            capture_output=True, text=True, encoding="utf-8", env=env, timeout=30,
        )
        self.assertEqual(res_text.returncode, 0, res_text.stderr)
        self.assertIn("Transcript scorecard", res_text.stdout)
        self.assertIn("Bash", res_text.stdout)

        reqs = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "memory_audit", "arguments": {"since": "2026-12-01"}}},
        ]
        mcp = subprocess.run(
            [sys.executable, "-m", "agent_memory", "serve"],
            input="".join(json.dumps(r) + "\n" for r in reqs),
            capture_output=True, text=True, encoding="utf-8", env=env, timeout=30,
        )
        self.assertEqual(mcp.returncode, 0, mcp.stderr)
        out = [json.loads(line) for line in mcp.stdout.splitlines()]
        mcp_data = json.loads(out[1]["result"]["content"][0]["text"])
        self.assertEqual(mcp_data["sessions"]["total"], 1)


if __name__ == "__main__":
    unittest.main()
