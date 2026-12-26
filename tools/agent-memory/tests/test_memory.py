import http.client
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def claude_line(role, content, ts="2026-12-01T10:00:00Z", **extra):
    return json.dumps({"type": role, "sessionId": "s1", "cwd": "C:\\proj\\sampleapp", "timestamp": ts,
                       "message": {"role": role, "content": content}, **extra}) + "\n"


class MemoryTest(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("AGENT_MEMORY_ONLY_ROOTS", None)
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.projects = self.home / "claude" / "proj"
        self.projects.mkdir(parents=True)
        self.codex = self.home / "codex"
        self.codex.mkdir()
        os.environ["AGENT_MEMORY_DB"] = str(self.home / "m.db")
        os.environ["AGENT_MEMORY_EXTRA_ROOTS"] = os.pathsep.join(
            [f"claude={self.home / 'claude'}", f"codex={self.codex}"])
        os.environ["CODEX_HOME"] = str(self.home / "nocodex")
        os.environ["CLAUDE_CONFIG_DIR"] = str(self.home / "noclaude")
        os.environ["USERPROFILE"] = os.environ["HOME"] = str(self.home)
        from agent_memory import store
        self.store = store
        self.conn = store.connect()
        self.transcript = self.projects / "s1.jsonl"

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def write(self, text, mode="a"):
        with open(self.transcript, mode, encoding="utf-8") as f:
            f.write(text)

    def test_background_ingest_survives_a_folder_that_vanishes(self):
        from unittest import mock
        from agent_memory import server
        self.write(claude_line("user", "Nach dem Fehler gelesen"))
        scan = self.store.discover_files
        calls = []

        def vanishing():
            calls.append(1)
            if len(calls) == 1:
                raise FileNotFoundError(2, "No such file or directory", "gone")
            return scan()

        with mock.patch.object(server, "INGEST_INTERVAL", 0.01), \
                mock.patch.object(self.store, "discover_files", vanishing), \
                mock.patch("sys.stderr"):
            mem = server.Memory()
            deadline = time.monotonic() + 5
            count = 0
            while not count and time.monotonic() < deadline:
                time.sleep(0.02)
                count = self.conn.execute("SELECT count(*) FROM events").fetchone()[0]
            mem.conn.close()
        self.assertEqual(count, 1)

    def test_ingest_is_incremental_and_waits_for_complete_lines(self):
        self.write(claude_line("user", "Ich wohne in Berlin"))
        self.write(claude_line("assistant", [{"type": "text", "text": "Notiert"},
                                             {"type": "tool_use", "name": "Bash", "input": {"command": "ls"}}]))
        self.write('{"type": "user", "message": {"role": "user", "content": "half')
        stats = self.store.ingest(self.conn)
        self.assertEqual(stats["events"], 3)
        self.write(' line"}}\n')
        stats = self.store.ingest(self.conn)
        self.assertEqual(stats["events"], 1)
        turns = [r["turn"] for r in self.conn.execute("SELECT turn FROM events ORDER BY seq")]
        self.assertEqual(turns, [0, 1, 2, 3])
        self.assertEqual(self.store.ingest(self.conn)["files_changed"], 0)

    def test_forked_transcript_does_not_duplicate_copied_history(self):
        self.write(claude_line("user", "original question", uuid="u1"))
        self.write(claude_line("assistant", "original answer", uuid="u2"))
        fork = self.projects / "s2.jsonl"
        fork.write_text(claude_line("user", "original question", uuid="u1") + claude_line("assistant", "original answer", uuid="u2")
                        + claude_line("user", "follow-up in the fork", uuid="u3"), encoding="utf-8")
        self.store.ingest(self.conn)
        rows = self.conn.execute("SELECT session_id, turn, text FROM events ORDER BY session_id, turn").fetchall()
        self.assertEqual([tuple(r) for r in rows], [("s1", 0, "original question"), ("s1", 1, "original answer"), ("s2", 0, "follow-up in the fork")])

    def test_events_are_append_only(self):
        self.write(claude_line("user", "hello"))
        self.store.ingest(self.conn)
        with self.assertRaisesRegex(sqlite3.IntegrityError, "append-only"):
            self.conn.execute("UPDATE events SET text='x'")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "append-only"):
            self.conn.execute("DELETE FROM events")

    def test_search_survives_fts_syntax_and_falls_back_to_or(self):
        self.write(claude_line("user", "Deploy host for sampleapp is worker"))
        self.store.ingest(self.conn)
        self.assertTrue(self.store.search_events(self.conn, 'sampleapp "deploy'))
        self.assertTrue(self.store.search_events(self.conn, "sampleapp unrelatedword"))
        self.assertEqual(self.store.search_pointers(self.conn, "sampleapp")[0]["session_id"], "s1")

    def test_fact_supersedes_and_flags_newer_mentions(self):
        self.write(claude_line("user", "My city is Berlin"))
        self.store.ingest(self.conn)
        seq = self.conn.execute("SELECT seq FROM events").fetchone()[0]
        first = self.store.remember(self.conn, "user.city", "Berlin", [seq])
        with self.assertRaisesRegex(ValueError, "unknown event seq"):
            self.store.remember(self.conn, "user.city", "Rome", [999999])
        self.write(claude_line("user", "I moved, my city is now Lisbon", ts="2026-12-02T10:00:00Z"))
        self.store.ingest(self.conn)
        stale = self.store.search_facts(self.conn, "city")[0]
        self.assertEqual(stale["value"], "Berlin")
        self.assertIn("Lisbon", stale["possibly_stale"][0]["snip"])
        new_seq = stale["possibly_stale"][0]["seq"]
        second = self.store.remember(self.conn, "User.City", "Lisbon", [new_seq])
        self.assertEqual(second["superseded"], [first["id"]])
        facts = self.store.search_facts(self.conn, "city")
        self.assertEqual([(f["value"], "possibly_stale" in f) for f in facts], [("Lisbon", False)])

    def test_codex_and_alias_files(self):
        sid = "00000000-0000-4000-8000-000000000001"
        lines = [
            {"type": "session_meta", "payload": {"cwd": "C:\\proj\\demo"}},
            {"type": "response_item", "payload": {"type": "message", "role": "developer", "content": [{"type": "input_text", "text": "system prompt"}]}},
            {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "fix the smtp port"}]}},
            {"type": "response_item", "payload": {"type": "custom_tool_call", "name": "exec", "input": "ls"}},
            {"type": "response_item", "payload": {"type": "custom_tool_call_output", "output": [{"type": "input_text", "text": "ok"}]}},
        ]
        body = "".join(json.dumps(x) + "\n" for x in lines)
        (self.codex / f"rollout-2026-12-04T18-14-38-{sid}.jsonl").write_text(body, encoding="utf-8")
        self.store.ingest(self.conn)
        archived = self.codex / "archived"
        archived.mkdir()
        (archived / f"rollout-2026-12-04T18-14-38-{sid}.jsonl").write_text(body, encoding="utf-8")
        self.store.ingest(self.conn)
        rows = self.conn.execute("SELECT role, kind, tool FROM events WHERE session_id=? ORDER BY turn", (sid,)).fetchall()
        self.assertEqual([tuple(r) for r in rows], [("user", "text", None), ("assistant", "tool_use", "exec"), ("tool", "tool_result", None)])

    def test_mcp_server_roundtrip(self):
        self.write(claude_line("user", "Remember the gate runs on worker"))
        self.store.ingest(self.conn)
        env = dict(os.environ, PYTHONPATH=str(ROOT))
        reqs = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "memory_search", "arguments": {"query": "gate"}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "memory_query", "arguments": {"sql": "DELETE FROM facts"}}},
        ]
        p = subprocess.run([sys.executable, "-m", "agent_memory", "serve"], input="".join(json.dumps(r) + "\n" for r in reqs),
                           capture_output=True, text=True, encoding="utf-8", env=env, timeout=60)
        out = [json.loads(line) for line in p.stdout.splitlines()]
        self.assertEqual([o["id"] for o in out], [1, 2, 3, 4])
        self.assertIn("L0 facts", out[0]["result"]["instructions"])
        self.assertEqual(len(out[1]["result"]["tools"]), 8)
        found = json.loads(out[2]["result"]["content"][0]["text"])
        self.assertIn("«gate»", found["events"][0]["snip"])
        self.assertTrue(out[3]["result"]["isError"])

    def test_install_is_idempotent_and_keeps_other_settings(self):
        from agent_memory import install
        claude = self.home / ".claude.json"
        claude.write_text(json.dumps({"mcpServers": {"browse": {"command": "b"}}, "theme": "dark"}), encoding="utf-8")
        codex = self.home / "config.toml"
        codex.write_text('model = "x"\n\n[mcp_servers.agent-memory]\ncommand = "old"\n\n'
                         '[mcp_servers.agent-memory.tools.memory_query]\napproval = "auto"\n\n[desktop]\nfont = 16\n',
                         encoding="utf-8")
        self.assertEqual(install.claude(claude, check=True), "MISSING (run install without --check)")
        self.assertEqual([install.claude(claude, False), install.claude(claude, False)], ["written", "ok"])
        self.assertEqual([install.codex(codex, False), install.codex(codex, False)], ["written", "ok"])
        data = json.loads(claude.read_text(encoding="utf-8"))
        self.assertEqual((data["theme"], sorted(data["mcpServers"])), ("dark", ["agent-memory", "browse"]))
        text = codex.read_text(encoding="utf-8")
        self.assertNotIn('"old"', text)
        for kept in ('model = "x"', "[mcp_servers.agent-memory.tools.memory_query]", "[desktop]\nfont = 16"):
            self.assertIn(kept, text)
        self.assertEqual(text.count("[mcp_servers.agent-memory]"), 1)

    def test_install_http_mode_migrates_from_stdio_and_keeps_other_settings(self):
        from agent_memory import install
        url = "http://127.0.0.1:47190/mcp"
        claude = self.home / ".claude.json"
        claude.write_text(json.dumps({"mcpServers": {"browse": {"command": "b"}}, "theme": "dark"}), encoding="utf-8")
        codex = self.home / "config.toml"
        codex.write_text('model = "x"\n\n[mcp_servers.agent-memory]\ncommand = "old"\nargs = ["a"]\n\n'
                         '[mcp_servers.agent-memory.env]\nPYTHONPATH = "old"\n\n'
                         '[mcp_servers.agent-memory.tools.memory_query]\napproval = "auto"\n\n[desktop]\nfont = 16\n',
                         encoding="utf-8")
        self.assertEqual(install.claude(claude, check=True, url=url), "MISSING (run install without --check)")
        self.assertEqual([install.claude(claude, False, url=url), install.claude(claude, False, url=url)], ["written", "ok"])
        self.assertEqual([install.codex(codex, False, url=url), install.codex(codex, False, url=url)], ["written", "ok"])
        data = json.loads(claude.read_text(encoding="utf-8"))
        self.assertEqual(data["mcpServers"]["agent-memory"], {"type": "http", "url": url})
        self.assertEqual((data["theme"], sorted(data["mcpServers"])), ("dark", ["agent-memory", "browse"]))
        text = codex.read_text(encoding="utf-8")
        self.assertIn(f"url = '{url}'", text)
        self.assertNotIn("agent-memory.env", text)
        self.assertNotIn('"old"', text)
        for kept in ('model = "x"', "[mcp_servers.agent-memory.tools.memory_query]", "[desktop]\nfont = 16"):
            self.assertIn(kept, text)

    def test_search_returns_facts_while_another_writer_holds_the_lock(self):
        from agent_memory import server
        self.write(claude_line("user", "The user lives in Lisbon"))
        self.store.ingest(self.conn)
        seq = self.conn.execute("SELECT max(seq) FROM events").fetchone()[0]
        self.store.remember(self.conn, "user.city", "Lisbon", [seq])
        mem = server.Memory(background_ingest=False)
        writer = self.store.connect()
        writer.execute("BEGIN IMMEDIATE")
        try:
            start = time.monotonic()
            result = mem.call("memory_search", {"query": "Lisbon"})
            elapsed = time.monotonic() - start
        finally:
            writer.execute("ROLLBACK")
            writer.close()
            mem.conn.close()
        self.assertEqual([f["key"] for f in result["facts"]], ["user.city"])
        self.assertLess(elapsed, 2)

    def test_http_daemon_roundtrip_and_security(self):
        from agent_memory import server
        self.write(claude_line("user", "Remember the shared daemon runs on localhost"))
        self.store.ingest(self.conn)
        mem = server.Memory(background_ingest=False)
        httpd = server.create_http_server(mem, host="127.0.0.1", port=0)
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            health = server.health_check(port=port)
            self.assertTrue(health and health["ok"])

            def req(method, path, body=None, headers=None):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                try:
                    raw = json.dumps(body).encode("utf-8") if body is not None else None
                    hdrs = {"Content-Type": "application/json"} if raw is not None else {}
                    if headers:
                        hdrs.update(headers)
                    c.request(method, path, body=raw, headers=hdrs)
                    resp = c.getresponse()
                    return resp.status, resp.read().decode("utf-8")
                finally:
                    c.close()

            status, data = req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}})
            self.assertEqual(status, 200)
            self.assertIn("L0 facts", json.loads(data)["result"]["instructions"])

            status, data = req("POST", "/mcp", {"jsonrpc": "2.0", "method": "notifications/initialized"})
            self.assertEqual((status, data), (202, ""))

            status, _ = req("GET", "/mcp")
            self.assertEqual(status, 405)

            status, _ = req("DELETE", "/mcp")
            self.assertEqual(status, 204)

            status, _ = req("POST", "/mcp", {"jsonrpc": "2.0", "id": 2, "method": "ping"}, headers={"Origin": "https://evil.example"})
            self.assertEqual(status, 403)

            status, _ = req("POST", "/mcp", {"jsonrpc": "2.0", "id": 2, "method": "ping"}, headers={"Host": "evil.example:47190"})
            self.assertEqual(status, 403)

            def call_search(i):
                st, body = req("POST", "/mcp", {"jsonrpc": "2.0", "id": 10 + i, "method": "tools/call",
                                                "params": {"name": "memory_search", "arguments": {"query": "daemon"}}})
                self.assertEqual(st, 200)
                found = json.loads(json.loads(body)["result"]["content"][0]["text"])
                self.assertIn("«daemon»", found["events"][0]["snip"])

            with ThreadPoolExecutor(max_workers=6) as pool:
                list(pool.map(call_search, range(12)))

            status, data = req("POST", "/mcp", {"jsonrpc": "2.0", "id": 99, "method": "tools/call",
                                                "params": {"name": "memory_query", "arguments": {"sql": "DELETE FROM facts"}}})
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(data)["result"]["isError"])
        finally:
            httpd.shutdown()
            httpd.server_close()
            mem.conn.close()


if __name__ == "__main__":
    unittest.main()
