import io
import sqlite3
import unittest
from contextlib import closing, redirect_stdout
from unittest.mock import patch

import dashboard


class Dashboard(unittest.TestCase):
    def setUp(self):
        self.db = self.enterContext(closing(sqlite3.connect(":memory:")))
        self.db.executescript("""
          CREATE TABLE jobs(branch,sha);
          CREATE TABLE runs(id,branch,rev,host,state,started,ended);
          INSERT INTO jobs VALUES('review','abc');
          INSERT INTO runs VALUES(1,'sample','123','builder','Failed',1,5);

        """)

    def probe(self):
        return [("builder", {"error": "private log"}, False)]

    def test_local_read_only(self):
        self.db.execute('PRAGMA query_only=ON')
        output = dashboard.report(self.db, self.probe)
        for word in ("Unavailable", "review", "abc", "Failed", "4.0s", "builder", "sample"):
            self.assertIn(word, output)
        self.assertNotIn("private log", output)

    def test_short_window(self):
        self.db.executemany("INSERT INTO jobs VALUES(?,?)", [("x" * 100, "123")] * 20)
        output = dashboard.report(self.db, self.probe, 32, 11)
        self.assertIn("Queue  (2 of 21)", output)
        self.assertLessEqual(len(output.splitlines()), 11)
        self.assertTrue(all(len(line) <= 32 for line in output.splitlines()))

    def test_redirect_prints_once(self):
        self.db.execute("INSERT INTO jobs VALUES(?,?)", ("bad\033[2J", "123"))
        with redirect_stdout(io.StringIO()) as out:
            dashboard.display(self.db, self.probe, True)
        self.assertNotIn("\033", out.getvalue())
        self.assertEqual(out.getvalue().count("Workers"), 1)

    def test_watch_restores_screen(self):
        with redirect_stdout(io.StringIO()) as out, patch.object(out, "isatty", return_value=True), \
                patch.object(dashboard.os, "name", "posix"), patch.dict("os.environ", TERM="xterm"), \
                patch.object(dashboard.time, "sleep", side_effect=[None, KeyboardInterrupt]):
            dashboard.display(self.db, self.probe, True)
        self.assertEqual(out.getvalue().count("Workers"), 2)
        self.assertTrue(out.getvalue().endswith("\033[?1049l"))
