import json
import os
import re
import sqlite3
import time
from pathlib import Path

from .parse import PARSERS, session_id_for, source_roots

WAL_LIMIT_BYTES = 64 * 1024 * 1024

SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS files(
  path TEXT PRIMARY KEY, source TEXT NOT NULL, session_id TEXT NOT NULL,
  offset INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0, mtime REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok');
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, source TEXT NOT NULL, cwd TEXT, title TEXT,
  started TEXT, ended TEXT, n_events INTEGER NOT NULL DEFAULT 0, file TEXT);
CREATE TABLE IF NOT EXISTS events(
  seq INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn INTEGER NOT NULL, ts TEXT,
  role TEXT NOT NULL, kind TEXT NOT NULL, tool TEXT, text TEXT NOT NULL,
  file TEXT NOT NULL, line_offset INTEGER NOT NULL, line_uid TEXT);
CREATE INDEX IF NOT EXISTS events_line_uid ON events(line_uid) WHERE line_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_session_turn ON events(session_id, turn);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE TRIGGER IF NOT EXISTS events_immutable_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events is an append-only log: write a new event or a fact instead'); END;
CREATE TRIGGER IF NOT EXISTS events_immutable_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events is an append-only log: write a new event or a fact instead'); END;
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  text, tool, content='events', content_rowid='seq', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS events_fts_insert AFTER INSERT ON events
  BEGIN INSERT INTO events_fts(rowid, text, tool) VALUES (new.seq, new.text, coalesce(new.tool, '')); END;
CREATE TABLE IF NOT EXISTS pointers(
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, from_turn INTEGER, to_turn INTEGER,
  label TEXT NOT NULL, kind TEXT NOT NULL, created TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS pointers_one_per_session ON pointers(session_id) WHERE kind = 'session';
CREATE VIRTUAL TABLE IF NOT EXISTS pointers_fts USING fts5(
  label, content='pointers', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS pointers_ai AFTER INSERT ON pointers
  BEGIN INSERT INTO pointers_fts(rowid, label) VALUES (new.id, new.label); END;
CREATE TRIGGER IF NOT EXISTS pointers_ad AFTER DELETE ON pointers
  BEGIN INSERT INTO pointers_fts(pointers_fts, rowid, label) VALUES ('delete', old.id, old.label); END;
CREATE TRIGGER IF NOT EXISTS pointers_au AFTER UPDATE ON pointers
  BEGIN INSERT INTO pointers_fts(pointers_fts, rowid, label) VALUES ('delete', old.id, old.label);
        INSERT INTO pointers_fts(rowid, label) VALUES (new.id, new.label); END;
CREATE TABLE IF NOT EXISTS facts(
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, value TEXT NOT NULL, sources TEXT NOT NULL,
  created TEXT NOT NULL, superseded_by INTEGER REFERENCES facts(id),
  hits INTEGER NOT NULL DEFAULT 0, last_hit TEXT);
CREATE INDEX IF NOT EXISTS facts_active ON facts(key) WHERE superseded_by IS NULL;
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS api_calls(
  message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, ts TEXT, model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  total_input_tokens INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS api_calls_ts ON api_calls(ts);
CREATE INDEX IF NOT EXISTS api_calls_session ON api_calls(session_id, ts);
CREATE TABLE IF NOT EXISTS compactions(
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, ts TEXT, trigger TEXT,
  pre_tokens INTEGER, post_tokens INTEGER, duration_ms INTEGER, line_uid TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS compactions_ts ON compactions(ts);
CREATE TABLE IF NOT EXISTS tool_outcomes(
  tool_use_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, ts TEXT, tool TEXT,
  is_error INTEGER NOT NULL DEFAULT 0, result_chars INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS tool_outcomes_ts ON tool_outcomes(ts);
"""

NOISE_PREFIXES = ("<", "# AGENTS.md", "Caveat:", "[Request interrupted")
T3_HEADER_RE = re.compile(r"^(?:\[T3 Code[^\]]*\]\s*\n+)+")


def default_db_path() -> Path:
    if os.environ.get("AGENT_MEMORY_DB"):
        return Path(os.environ["AGENT_MEMORY_DB"])
    base = os.environ.get("LOCALAPPDATA") or Path.home() / '.local/share'
    return Path(base) / "workflow-tools" / "memory.db"


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def connect(path: Path | None = None) -> sqlite3.Connection:
    path = path or default_db_path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        path.touch(mode=0o600, exist_ok=False)
    except FileExistsError:
        pass
    conn = sqlite3.connect(path, timeout=60, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=60000")
    conn.execute(f"PRAGMA journal_size_limit={WAL_LIMIT_BYTES}")
    conn.executescript(SCHEMA)
    if {"original_chars", "call_id"} <= {row["name"] for row in conn.execute("PRAGMA table_info(events)")}:
        return conn
    conn.execute("BEGIN IMMEDIATE")
    try:
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(events)")}
        if "original_chars" not in cols:
            conn.execute("ALTER TABLE events ADD COLUMN original_chars INTEGER")
        if "call_id" not in cols:
            conn.execute("ALTER TABLE events ADD COLUMN call_id TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS events_call ON events(session_id, call_id, turn) WHERE call_id IS NOT NULL")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return conn


def connect_readonly(path: Path | None = None) -> sqlite3.Connection:
    path = path or default_db_path()
    conn = sqlite3.connect(f"{path.absolute().as_uri()}?mode=ro", uri=True, timeout=60, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=60000")
    conn.execute("PRAGMA query_only=1")
    return conn


def checkpoint(conn: sqlite3.Connection, mode: str = "TRUNCATE") -> dict:
    if mode not in ("PASSIVE", "FULL", "RESTART", "TRUNCATE"):
        raise ValueError(f"invalid checkpoint mode: {mode}")
    row = conn.execute(f"PRAGMA wal_checkpoint({mode})").fetchone()
    return {"busy": row[0], "log": row[1], "checkpointed": row[2]} if row else {"busy": 0, "log": 0, "checkpointed": 0}


def discover_files() -> list[tuple[str, Path]]:
    out = []
    for source, root in source_roots():
        for p in root.rglob("*.jsonl"):
            if p.is_file() and not p.is_symlink():
                out.append((source, p))
    return out


def birth_time(st: os.stat_result) -> float:
    return getattr(st, "st_birthtime", st.st_ctime)


def _persist_metrics(conn: sqlite3.Connection, api_rows: list[tuple], comp_rows: list[tuple],
                     use_rows: list[tuple], res_rows: list[tuple]) -> None:
    if api_rows:
        conn.executemany(
            "INSERT INTO api_calls(message_id, session_id, ts, model, input_tokens, cache_read_tokens, "
            "cache_write_tokens, output_tokens, total_input_tokens) VALUES (?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(message_id) DO UPDATE SET "
            "ts=coalesce(excluded.ts, api_calls.ts), "
            "model=coalesce(excluded.model, api_calls.model), "
            "input_tokens=max(api_calls.input_tokens, excluded.input_tokens), "
            "cache_read_tokens=max(api_calls.cache_read_tokens, excluded.cache_read_tokens), "
            "cache_write_tokens=max(api_calls.cache_write_tokens, excluded.cache_write_tokens), "
            "output_tokens=max(api_calls.output_tokens, excluded.output_tokens), "
            "total_input_tokens=max(api_calls.total_input_tokens, excluded.total_input_tokens)",
            api_rows,
        )
    if comp_rows:
        conn.executemany(
            "INSERT OR IGNORE INTO compactions(session_id, ts, trigger, pre_tokens, post_tokens, duration_ms, line_uid) "
            "VALUES (?,?,?,?,?,?,?)",
            comp_rows,
        )
    if use_rows:
        conn.executemany(
            "INSERT INTO tool_outcomes(tool_use_id, session_id, ts, tool, is_error, result_chars) VALUES (?,?,?,?,0,0) "
            "ON CONFLICT(tool_use_id) DO UPDATE SET "
            "tool=coalesce(excluded.tool, tool_outcomes.tool), "
            "ts=coalesce(tool_outcomes.ts, excluded.ts)",
            use_rows,
        )
    if res_rows:
        conn.executemany(
            "INSERT INTO tool_outcomes(tool_use_id, session_id, ts, tool, is_error, result_chars) VALUES (?,?,?,NULL,?,?) "
            "ON CONFLICT(tool_use_id) DO UPDATE SET "
            "ts=coalesce(excluded.ts, tool_outcomes.ts), "
            "is_error=max(tool_outcomes.is_error, excluded.is_error), "
            "result_chars=max(tool_outcomes.result_chars, excluded.result_chars)",
            res_rows,
        )


def ingest(conn: sqlite3.Connection, budget_seconds: float | None = None, progress=None) -> dict:
    started = time.monotonic()
    stats = {"files_seen": 0, "files_changed": 0, "events": 0, "pending": 0}
    known = {r["path"]: r for r in conn.execute("SELECT path, offset, size, mtime FROM files")}
    work = []
    for source, p in discover_files():
        stats["files_seen"] += 1
        try:
            st = p.stat()
        except OSError:
            continue
        k = known.get(str(p))
        if k and k["size"] == st.st_size and k["mtime"] == st.st_mtime:
            continue
        work.append((source, p, st))
    work.sort(key=lambda w: birth_time(w[2]))
    touched = set()
    for i, (source, p, st) in enumerate(work):
        if budget_seconds is not None and time.monotonic() - started > budget_seconds:
            stats["pending"] = len(work) - i
            break
        n, sid = _ingest_file(conn, source, p, st)
        stats["files_changed"] += 1
        stats["events"] += n
        if n:
            touched.add(sid)
        if progress and i % 50 == 0:
            progress(i, len(work), stats["events"])
    for sid in touched:
        refresh_session_pointer(conn, sid)
    conn.execute("INSERT OR REPLACE INTO meta VALUES('last_ingest', ?)", (now_iso(),))
    if stats["files_changed"] > 0:
        conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
    return stats


def _ingest_file(conn: sqlite3.Connection, source: str, path: Path, st: os.stat_result) -> tuple[int, str]:
    sid = session_id_for(source, path)
    parser = PARSERS[source]
    conn.execute("BEGIN IMMEDIATE")
    try:
        row = conn.execute("SELECT offset FROM files WHERE path=?", (str(path),)).fetchone()
        offset = row["offset"] if row else 0
        if not row and conn.execute(
                "SELECT 1 FROM files WHERE session_id=? AND source=? AND size=?", (sid, source, st.st_size)).fetchone():
            conn.execute("INSERT INTO files(path, source, session_id, offset, size, mtime, status) VALUES (?,?,?,?,?,?, 'alias')",
                         (str(path), source, sid, st.st_size, st.st_size, st.st_mtime))
            conn.execute("COMMIT")
            return 0, sid
        if st.st_size < offset:
            conn.execute("UPDATE files SET status='shrunk', size=?, mtime=? WHERE path=?", (st.st_size, st.st_mtime, str(path)))
            conn.execute("COMMIT")
            return 0, sid
        srow = conn.execute("SELECT n_events, cwd, title, started, ended FROM sessions WHERE id=?", (sid,)).fetchone()
        turn = srow["n_events"] if srow else 0
        cwd = srow["cwd"] if srow else None
        title = srow["title"] if srow else None
        first_ts = srow["started"] if srow else None
        last_ts = srow["ended"] if srow else None
        n = 0
        links = {r[0] for r in conn.execute("SELECT text FROM events WHERE session_id=? AND kind='link'", (sid,))}
        with open(path, "rb") as f:
            f.seek(offset)
            data = f.read(st.st_size - offset)
        end = data.rfind(b"\n") + 1
        pos = 0
        rows = []
        api_rows = []
        comp_rows = []
        use_rows = []
        res_rows = []
        batch_uids = set()
        while pos < end:
            nl = data.index(b"\n", pos)
            line_offset = offset + pos
            raw = data[pos:nl]
            pos = nl + 1
            if not raw.strip():
                continue
            try:
                d = json.loads(raw)
            except (ValueError, UnicodeDecodeError):
                continue
            if not isinstance(d, dict):
                continue
            r = parser(d)
            cwd = r.cwd or cwd
            title = r.title or title
            if r.api_call:
                ac = r.api_call
                api_rows.append((
                    ac.message_id, sid, ac.ts, ac.model, ac.input_tokens, ac.cache_read_tokens,
                    ac.cache_write_tokens, ac.output_tokens, ac.total_input_tokens,
                ))
            if r.compaction:
                cp = r.compaction
                comp_rows.append((sid, cp.ts, cp.trigger, cp.pre_tokens, cp.post_tokens, cp.duration_ms, cp.line_uid))
            for tuid, tname, tts in r.tool_uses:
                use_rows.append((tuid, sid, tts, tname))
            for tuid, tts, is_err, rchars in r.tool_results:
                res_rows.append((tuid, sid, tts, 1 if is_err else 0, rchars))
            if r.line_uid and r.events:
                if r.line_uid in batch_uids or conn.execute(
                        "SELECT 1 FROM events WHERE line_uid=? LIMIT 1", (r.line_uid,)).fetchone():
                    continue
                batch_uids.add(r.line_uid)
            for ev in r.events:
                if ev.kind == "link":
                    if ev.text in links:
                        continue
                    links.add(ev.text)
                rows.append((sid, turn, ev.ts, ev.role, ev.kind, ev.tool, ev.text, str(path), line_offset, r.line_uid, ev.original_chars, ev.call_id))
                turn += 1
                n += 1
                if ev.ts:
                    first_ts = first_ts or ev.ts
                    last_ts = ev.ts
        conn.executemany(
            "INSERT INTO events(session_id, turn, ts, role, kind, tool, text, file, line_offset, line_uid, original_chars, call_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            rows)
        _persist_metrics(conn, api_rows, comp_rows, use_rows, res_rows)
        conn.execute(
            "INSERT INTO sessions(id, source, cwd, title, started, ended, n_events, file) VALUES (?,?,?,?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET cwd=excluded.cwd, title=excluded.title, started=excluded.started, "
            "ended=excluded.ended, n_events=excluded.n_events",
            (sid, source, cwd, title, first_ts, last_ts, turn, str(path)))
        conn.execute(
            "INSERT INTO files(path, source, session_id, offset, size, mtime) VALUES (?,?,?,?,?,?) "
            "ON CONFLICT(path) DO UPDATE SET offset=excluded.offset, size=excluded.size, mtime=excluded.mtime, status='ok'",
            (str(path), source, sid, offset + end, st.st_size, st.st_mtime))
        conn.execute("COMMIT")
        return n, sid
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def backfill_usage(conn: sqlite3.Connection, days: int | None = 14) -> dict:
    cutoff_mtime = (time.time() - days * 86400.0) if days is not None else 0.0
    stats = {"files_scanned": 0, "api_calls": 0, "compactions": 0, "tool_outcomes": 0, "pointers_refreshed": 0}
    for source, path in discover_files():
        if source != "claude":
            continue
        try:
            st = path.stat()
        except OSError:
            continue
        if st.st_mtime < cutoff_mtime:
            continue
        sid = session_id_for(source, path)
        parser = PARSERS[source]
        api_rows = []
        comp_rows = []
        use_rows = []
        res_rows = []
        try:
            with open(path, "rb") as f:
                for raw in f:
                    if not raw.strip():
                        continue
                    try:
                        d = json.loads(raw)
                    except (ValueError, UnicodeDecodeError):
                        continue
                    if not isinstance(d, dict):
                        continue
                    r = parser(d)
                    if r.api_call:
                        ac = r.api_call
                        api_rows.append((
                            ac.message_id, sid, ac.ts, ac.model, ac.input_tokens, ac.cache_read_tokens,
                            ac.cache_write_tokens, ac.output_tokens, ac.total_input_tokens,
                        ))
                    if r.compaction:
                        cp = r.compaction
                        comp_rows.append((sid, cp.ts, cp.trigger, cp.pre_tokens, cp.post_tokens, cp.duration_ms, cp.line_uid))
                    for tuid, tname, tts in r.tool_uses:
                        use_rows.append((tuid, sid, tts, tname))
                    for tuid, tts, is_err, rchars in r.tool_results:
                        res_rows.append((tuid, sid, tts, 1 if is_err else 0, rchars))
        except OSError:
            continue
        if api_rows or comp_rows or use_rows or res_rows:
            conn.execute("BEGIN IMMEDIATE")
            try:
                _persist_metrics(conn, api_rows, comp_rows, use_rows, res_rows)
                conn.execute("COMMIT")
            except BaseException:
                conn.execute("ROLLBACK")
                raise
        stats["files_scanned"] += 1
        stats["api_calls"] += len(api_rows)
        stats["compactions"] += len(comp_rows)
        stats["tool_outcomes"] += len(res_rows)

    missing_rows = conn.execute(
        "SELECT session_id FROM pointers WHERE kind = 'session' AND label NOT LIKE '%asked:%'"
    ).fetchall()
    for row in missing_rows:
        refresh_session_pointer(conn, row["session_id"])
    stats["pointers_refreshed"] = len(missing_rows)
    conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
    return stats


def _clean_prompt(text: str) -> str:
    s = T3_HEADER_RE.sub("", text.lstrip()).lstrip()
    if not s or s.startswith(NOISE_PREFIXES):
        return ""
    return s


def refresh_session_pointer(conn: sqlite3.Connection, sid: str) -> None:
    s = conn.execute("SELECT * FROM sessions WHERE id=?", (sid,)).fetchone()
    if not s:
        return
    raw_prompts = [r["text"] for r in conn.execute(
        "SELECT text FROM events WHERE session_id=? AND role='user' AND kind='text' ORDER BY turn LIMIT 20", (sid,))]
    prompts = [p for p in (_clean_prompt(x) for x in raw_prompts) if p]
    last = conn.execute(
        "SELECT text FROM events WHERE session_id=? AND role='assistant' AND kind='text' ORDER BY turn DESC LIMIT 1",
        (sid,)).fetchone()
    links = [r["text"] for r in conn.execute(
        "SELECT DISTINCT text FROM events WHERE session_id=? AND kind='link' LIMIT 10", (sid,))]
    parts = [
        f"{s['source']} session {sid}",
        f"{(s['started'] or '')[:10]} .. {(s['ended'] or '')[:10]} in {s['cwd'] or '?'}",
    ]
    if s["title"]:
        parts.append(f"title: {s['title']}")
    if prompts:
        parts.append("asked: " + _short(prompts[0], 400))
        if len(prompts) > 1:
            parts.append("later: " + " | ".join(_short(p, 120) for p in prompts[1:4]))
    if last:
        parts.append("ended with: " + _short(last["text"], 400))
    parts.extend(links)
    label = "\n".join(parts)
    conn.execute(
        "INSERT INTO pointers(session_id, from_turn, to_turn, label, kind, created) VALUES (?,?,?,?, 'session', ?) "
        "ON CONFLICT(session_id) WHERE kind = 'session' DO UPDATE SET to_turn=excluded.to_turn, label=excluded.label",
        (sid, 0, s["n_events"] - 1, label, now_iso()))


def _short(text: str, n: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1] + "…"


TOKEN_RE = re.compile(r"\w+", re.UNICODE)


def fts_queries(query: str) -> list[str]:
    tokens = TOKEN_RE.findall(query)
    out = [query]
    if tokens:
        quoted = [f'"{t}"' for t in tokens]
        out.append(" ".join(quoted))
        if len(quoted) > 1:
            out.append(" OR ".join(quoted))
    return out


def _fts(conn, sql: str, query: str, params: tuple) -> list[sqlite3.Row]:
    for q in fts_queries(query):
        try:
            rows = conn.execute(sql, (q, *params)).fetchall()
        except sqlite3.OperationalError:
            continue
        if rows:
            return rows
    return []


def search_events(conn, query: str, limit: int = 20, session_id: str | None = None, role: str | None = None,
                  kind: str | None = None, since: str | None = None, cwd: str | None = None) -> list[dict]:
    where, params = [], []
    if session_id:
        where.append("e.session_id = ?"); params.append(session_id)
    if role:
        where.append("e.role = ?"); params.append(role)
    if kind:
        where.append("e.kind = ?"); params.append(kind)
    if since:
        where.append("e.ts >= ?"); params.append(since)
    if cwd:
        where.append("s.cwd LIKE ?"); params.append(f"%{cwd}%")
    extra = (" AND " + " AND ".join(where)) if where else ""
    sql = (
        "SELECT e.seq, e.session_id, e.turn, e.ts, e.role, e.kind, e.tool, s.cwd, "
        "snippet(events_fts, 0, '«', '»', ' … ', 24) AS snip "
        "FROM events_fts JOIN events e ON e.seq = events_fts.rowid JOIN sessions s ON s.id = e.session_id "
        f"WHERE events_fts MATCH ?{extra} ORDER BY bm25(events_fts) LIMIT ?")
    return [dict(r) for r in _fts(conn, sql, query, (*params, limit))]


def search_pointers(conn, query: str, limit: int = 10) -> list[dict]:
    sql = ("SELECT p.id, p.session_id, p.from_turn, p.to_turn, p.kind, p.label FROM pointers_fts "
           "JOIN pointers p ON p.id = pointers_fts.rowid WHERE pointers_fts MATCH ? ORDER BY bm25(pointers_fts) LIMIT ?")
    return [dict(r) for r in _fts(conn, sql, query, (limit,))]


def search_facts(conn, query: str, limit: int = 10, touch: bool = True) -> list[dict]:
    tokens = [t.lower() for t in TOKEN_RE.findall(query)]
    if not tokens:
        return []
    rows = conn.execute("SELECT * FROM facts WHERE superseded_by IS NULL").fetchall()
    scored = []
    for r in rows:
        hay = f"{r['key']} {r['value']}".lower()
        score = sum(1 for t in tokens if t in hay)
        if score:
            scored.append((score, r))
    scored.sort(key=lambda x: (-x[0], -x[1]["hits"]))
    out = [fact_view(conn, r) for _, r in scored[:limit]]
    if touch:
        touch_facts(conn, [f["id"] for f in out])
    return out


def touch_facts(conn, ids: list[int]) -> None:
    if ids:
        conn.executemany("UPDATE facts SET hits = hits + 1, last_hit = ? WHERE id = ?", [(now_iso(), i) for i in ids])


def fact_view(conn, r: sqlite3.Row) -> dict:
    sources = json.loads(r["sources"])
    view = {"id": r["id"], "key": r["key"], "value": r["value"], "sources": sources, "created": r["created"], "hits": r["hits"]}
    newer = newer_mentions(conn, r["key"], max(sources) if sources else 0)
    if newer:
        view["possibly_stale"] = newer
    return view


def newer_mentions(conn, key: str, after_seq: int, limit: int = 3) -> list[dict]:
    tokens = [t for t in TOKEN_RE.findall(key.rsplit(".", 1)[-1]) if len(t) > 2]
    if not tokens:
        return []
    q = " ".join(f'"{t}"' for t in tokens)
    try:
        rows = conn.execute(
            "SELECT e.seq, e.session_id, e.turn, e.ts, snippet(events_fts, 0, '«', '»', ' … ', 16) AS snip "
            "FROM events_fts JOIN events e ON e.seq = events_fts.rowid "
            "WHERE events_fts MATCH ? AND e.seq > ? AND e.role = 'user' AND e.kind = 'text' "
            "ORDER BY e.seq DESC LIMIT ?", (q, after_seq, limit)).fetchall()
    except sqlite3.OperationalError:
        return []
    return [dict(x) for x in rows]


def remember(conn, key: str, value: str, sources: list[int]) -> dict:
    key = key.strip()
    if not key or not value.strip():
        raise ValueError("key and value must not be empty")
    if not sources:
        raise ValueError("sources must name at least one event seq that supports the fact")
    found = {r[0] for r in conn.execute(
        f"SELECT seq FROM events WHERE seq IN ({','.join('?' * len(sources))})", sources)}
    missing = [s for s in sources if s not in found]
    if missing:
        raise ValueError(f"unknown event seq: {missing}. Use seq values from search or read results")
    conn.execute("BEGIN IMMEDIATE")
    try:
        cur = conn.execute("INSERT INTO facts(key, value, sources, created) VALUES (?,?,?,?)",
                           (key, value.strip(), json.dumps(sorted(sources)), now_iso()))
        new_id = cur.lastrowid
        old = conn.execute("SELECT id FROM facts WHERE key = ? COLLATE NOCASE AND superseded_by IS NULL AND id != ?",
                           (key, new_id)).fetchall()
        conn.executemany("UPDATE facts SET superseded_by = ? WHERE id = ?", [(new_id, o[0]) for o in old])
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    return {"id": new_id, "superseded": [o[0] for o in old]}


def forget(conn, fact_id: int) -> None:
    conn.execute("UPDATE facts SET superseded_by = id WHERE id = ? AND superseded_by IS NULL", (fact_id,))


def add_note(conn, session_id: str, from_turn: int, to_turn: int, label: str) -> int:
    if not conn.execute("SELECT 1 FROM sessions WHERE id = ?", (session_id,)).fetchone():
        raise ValueError(f"unknown session {session_id}")
    cur = conn.execute(
        "INSERT INTO pointers(session_id, from_turn, to_turn, label, kind, created) VALUES (?,?,?,?, 'note', ?)",
        (session_id, from_turn, to_turn, label.strip(), now_iso()))
    return cur.lastrowid


def hot_facts(conn, limit: int = 25) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT * FROM facts WHERE superseded_by IS NULL ORDER BY hits DESC, created DESC LIMIT ?", (limit,)).fetchall()


def read_window(conn, session_id: str, from_turn: int = 0, to_turn: int | None = None, max_chars: int = 4000) -> list[dict]:
    if to_turn is None:
        to_turn = from_turn + 30
    rows = conn.execute(
        "SELECT seq, turn, ts, role, kind, tool, text FROM events WHERE session_id = ? AND turn BETWEEN ? AND ? ORDER BY turn",
        (session_id, from_turn, to_turn)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        if max_chars and len(d["text"]) > max_chars:
            d["text"] = d["text"][:max_chars] + f"\n[+{len(r['text']) - max_chars} chars: read again with max_chars=0]"
        out.append(d)
    return out


def verbatim(conn, seq: int) -> dict:
    r = conn.execute("SELECT file, line_offset FROM events WHERE seq = ?", (seq,)).fetchone()
    if not r:
        raise ValueError(f"unknown event seq {seq}")
    try:
        with open(r["file"], "rb") as f:
            f.seek(r["line_offset"])
            line = f.readline()
    except OSError as e:
        return {"error": f"source file unavailable: {e}"}
    return json.loads(line)
