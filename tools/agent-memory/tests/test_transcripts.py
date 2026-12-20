import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agent_memory import audit, server, store


class TranscriptTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {
            "AGENT_MEMORY_DB": str(self.home / "events.db"),
            "AGENT_MEMORY_ONLY_ROOTS": "claude=" + str(self.home),
        }))
        self.mem = server.Memory(background_ingest=False)
        self.addCleanup(self.mem.conn.close)

    def ingest(self, *items):
        with (self.home / "session.jsonl").open("w", encoding="utf-8") as f:
            for item in items:
                role = "assistant" if item["type"] == "tool_use" else "user"
                f.write(json.dumps({"timestamp": "2026-01-02T00:00:00Z", "type": role,
                                    "message": {"role": role, "content": [item]}}) + "\n")
        store.ingest(self.mem.conn)
        return audit.audit(self.mem.conn, since="2026-01-01")

    def test_virtual_tables(self):
        self.ingest(dict(type="text", text="hello"))
        for table in ("events_fts", "pointers_fts"):
            sql = f"SELECT rowid FROM {table} WHERE {table} MATCH 'hello'"
            self.assertTrue(self.mem.call("memory_query", {"sql": sql})["rows"])

    def test_large_result(self):
        result = self.ingest(dict(type="tool_result", content="x" * 1_100_000))
        self.assertEqual(result["heaviest_sessions"][0]["est_tokens"], 275000)
        self.assertEqual(result["sessions"]["over_huge"], 1)

    def test_concurrent_calls(self):
        result = self.ingest(dict(type="tool_use", id="a", name="Bash"),
                             dict(type="tool_use", id="b", name="Read"),
                             dict(type="tool_result", tool_use_id="a", content="abc"),
                             dict(type="tool_result", tool_use_id="b", content="xy"))
        self.assertEqual({t["tool"]: t["avg_chars"] for t in result["top_tools"]}, {"Bash": 3, "Read": 2})

    def test_codex_parallel_results(self):
        os.environ["AGENT_MEMORY_ONLY_ROOTS"] = "codex=" + str(self.home)
        items = [
            dict(type="function_call", call_id="a", name="first"),
            dict(type="function_call", call_id="b", name="second"),
            dict(type="function_call_output", call_id="a", output="x" * 80000),
            dict(type="function_call_output", call_id="b", output="yy"),
        ]
        with (self.home / "calls.jsonl").open("w", encoding="utf-8") as f:
            for item in items:
                f.write(json.dumps({"timestamp": "2026-01-02T00:00:00Z", "type": "response_item", "payload": item}) + "\n")
        store.ingest(self.mem.conn)
        result = audit.audit(self.mem.conn, since="2026-01-01")
        self.assertEqual({t["tool"]: t["avg_chars"] for t in result["top_tools"]}, {"first": 80000, "second": 2})
