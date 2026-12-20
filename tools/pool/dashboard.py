import json
import secrets
import sqlite3
import time
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def snapshot(db, probe):
    runs = db.execute("SELECT branch,rev,host,state,started,ended FROM runs ORDER BY id DESC LIMIT 100")
    return {
        "runs": runs.fetchall(),
        "queue": db.execute("SELECT branch,sha FROM jobs ORDER BY rowid").fetchall(),
        "hosts": [[name, {key: data.get(key) for key in ("cpu", "ram", "disk")}, ok]
                  for name, data, ok in probe()],
        "updated": time.time(),
    }


def create(db, probe, port):
    route = "/" + secrets.token_urlsafe(24) + "/"
    page = Path(__file__).with_name("dashboard.html").read_bytes()

    guard = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}" or self.headers.get("Origin"):
                self.send_error(403)
                return
            if self.path == route:
                body, mime = page, "text/html"
            elif self.path == route + "data":
                try:
                    with guard:
                        body, mime = json.dumps(snapshot(db, probe), allow_nan=False).encode(), "application/json"
                except (sqlite3.Error, ValueError, OSError):
                    self.send_error(503)
                    return
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", mime + "; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    return server, route


def serve(db, probe, port):
    server, route = create(db, probe, port)
    with server:
        print(f"http://127.0.0.1:{server.server_port}{route}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
