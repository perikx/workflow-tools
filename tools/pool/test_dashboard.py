import http.client
import json
import sqlite3
import threading
import unittest
from contextlib import closing

import dashboard


class Dashboard(unittest.TestCase):
    def test_local_read_only(self):
        db = self.enterContext(closing(sqlite3.connect(":memory:", check_same_thread=False)))
        db.executescript("""
          CREATE TABLE jobs(branch,sha);
          CREATE TABLE runs(id,branch,rev,host,state,started,ended);
          INSERT INTO jobs VALUES('review','abc');
          INSERT INTO runs VALUES(1,'sample','123','builder','Failed',1,5);
        """)
        server, route = dashboard.create(db, lambda: [("builder", {"error": "private log"}, False)], 0)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        def request(url, headers=None, method="GET"):
            with closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as client:
                client.request(method, url, headers=headers or {})
                response = client.getresponse()
                return response.status, response.read()

        self.assertEqual(request("/")[0], 404)
        self.assertEqual(request(route, {"Host": "example.com"})[0], 403)
        self.assertEqual(request(route, {"Origin": "https://example.com"})[0], 403)
        self.assertEqual(request(route, method="POST")[0], 501)
        status, data = request(route + "data")
        self.assertEqual(status, 200)
        self.assertNotIn(b"private log", data)
        self.assertEqual(json.loads(data)["queue"], [["review", "abc"]])
        self.assertEqual(json.loads(data)["runs"][0][3], "Failed")
