import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agent_memory import server, store, parse, install


class LocalTest(unittest.TestCase):
    def test_selected_folder_and_database(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {
            "AGENT_MEMORY_ONLY_ROOTS": "codex=" + folder,
            "AGENT_MEMORY_DB": str(Path(folder) / "index.db"),
        }):
            self.assertEqual(parse.source_roots(), [("codex", Path(folder))])
            self.assertEqual(install.server_entry()["env"]["AGENT_MEMORY_ONLY_ROOTS"], "codex=" + folder)
            mem = server.Memory(background_ingest=False)
            try:
                self.assertEqual(mem.call("memory_query", {"sql": "SELECT 1"})["rows"], [[1]])
                with self.assertRaises(store.sqlite3.DatabaseError):
                    mem.call("memory_query", {"sql": "ATTACH ':memory:' AS other"})
            finally:
                mem.conn.close()

    def test_empty_scope_fails_closed(self):
        with patch.dict(os.environ, {"AGENT_MEMORY_ONLY_ROOTS": ""}):
            with self.assertRaises(ValueError):
                install.server_entry()

    def test_duplicate_keys_leave_config_unchanged(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "config.json"
            original = '{"a":1,"a":2}'
            config.write_text(original)
            with self.assertRaises(ValueError):
                install.claude(config, False)
            self.assertEqual(config.read_text(), original)

    def test_local_only(self):
        with self.assertRaises(ValueError):
            server.create_http_server(None, host="0.0.0.0", port=0)

    def test_fresh_port_never_reuses_a_different_index(self):
        with patch.object(server, "health_check") as probe, patch.object(server, "Memory") as memory, \
                patch.object(server, "create_http_server") as create:
            httpd = create.return_value
            httpd.server_address = ("127.0.0.1", 12345)
            server.serve_http(port=0)
            probe.assert_not_called()
            create.assert_called_once_with(memory.return_value, host="127.0.0.1", port=0)
            httpd.serve_forever.assert_called_once()
            httpd.server_close.assert_called_once()

    def test_invalid_selection_never_scans_defaults(self):
        with patch.dict(os.environ, {"AGENT_MEMORY_ONLY_ROOTS": "other=."}):
            with self.assertRaises(ValueError):
                parse.source_roots()
