from datetime import datetime, timedelta, timezone
import sqlite3
from statistics import median

MB = 1048576.0


def default_since(days: int) -> str:
    dt = datetime.now(timezone.utc) - timedelta(days=days)
    return dt.strftime("%Y-%m-%d")


def _pct(part: float, whole: float) -> float:
    return round((part / whole) * 100.0, 1) if whole else 0.0


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()
    return row is not None


def _audit_api_usage(conn: sqlite3.Connection, cutoff: str) -> dict | None:
    if not _table_exists(conn, "api_calls"):
        return None
    summary = conn.execute(
        "SELECT count(*) AS calls, "
        "coalesce(sum(total_input_tokens), 0) AS total_in, "
        "coalesce(sum(cache_write_tokens), 0) AS total_cache_write, "
        "coalesce(sum(CASE WHEN total_input_tokens > 200000 THEN 1 ELSE 0 END), 0) AS calls_over_200k, "
        "coalesce(sum(CASE WHEN total_input_tokens > 200000 THEN total_input_tokens ELSE 0 END), 0) AS in_over_200k "
        "FROM api_calls WHERE ts >= ?",
        (cutoff,),
    ).fetchone()
    calls = summary["calls"] or 0
    if calls == 0:
        return None

    in_window = "SELECT session_id FROM api_calls WHERE ts >= ?"
    first_calls = [
        r[0]
        for r in conn.execute(
            "WITH ranked AS ("
            "  SELECT ts, total_input_tokens, row_number() OVER (PARTITION BY session_id ORDER BY ts, message_id) AS rn "
            f"  FROM api_calls WHERE total_input_tokens > 0 AND session_id IN ({in_window})"
            ") SELECT total_input_tokens FROM ranked WHERE rn = 1 AND ts >= ?",
            (cutoff, cutoff),
        )
    ]
    after_compaction = (
        "EXISTS(SELECT 1 FROM compactions c WHERE c.session_id = o.session_id AND c.ts > o.prev_ts AND c.ts <= o.ts)"
        if _table_exists(conn, "compactions")
        else "0"
    )
    cold_row = conn.execute(
        "WITH ordered AS ("
        "  SELECT session_id, ts, cache_write_tokens, "
        "  row_number() OVER w AS rn, lag(ts) OVER w AS prev_ts "
        f"  FROM api_calls WHERE session_id IN ({in_window}) "
        "  WINDOW w AS (PARTITION BY session_id ORDER BY ts, message_id)"
        "), tagged AS ("
        f"  SELECT cache_write_tokens AS tok, {after_compaction} AS pc "
        "  FROM ordered o WHERE rn > 1 AND ts >= ? AND cache_write_tokens > 50000"
        ") SELECT coalesce(sum(1 - pc), 0) AS n, coalesce(sum(CASE WHEN pc THEN 0 ELSE tok END), 0) AS tok, "
        "coalesce(sum(pc), 0) AS pc_n, coalesce(sum(CASE WHEN pc THEN tok ELSE 0 END), 0) AS pc_tok FROM tagged",
        (cutoff, cutoff),
    ).fetchone()

    comp_pre = []
    comp_dur = []
    if _table_exists(conn, "compactions"):
        for r in conn.execute(
            "SELECT pre_tokens, duration_ms FROM compactions WHERE ts >= ?",
            (cutoff,),
        ):
            if r["pre_tokens"] is not None:
                comp_pre.append(r["pre_tokens"])
            if r["duration_ms"] is not None:
                comp_dur.append(r["duration_ms"])

    tool_err = {"total": 0, "errors": 0, "error_rate_pct": 0.0, "by_tool": []}
    if _table_exists(conn, "tool_outcomes"):
        tr = conn.execute(
            "SELECT count(*) AS total, coalesce(sum(is_error), 0) AS errs "
            "FROM tool_outcomes WHERE ts >= ? AND result_chars > 0",
            (cutoff,),
        ).fetchone()
        total_out = tr["total"] or 0
        errs = tr["errs"] or 0
        by_tool = [
            {
                "tool": r["tool"],
                "calls": r["calls"],
                "errors": r["errs"],
                "error_rate_pct": _pct(r["errs"], r["calls"]),
            }
            for r in conn.execute(
                "SELECT coalesce(tool, '?') AS tool, count(*) AS calls, coalesce(sum(is_error), 0) AS errs "
                "FROM tool_outcomes WHERE ts >= ? AND result_chars > 0 "
                "GROUP BY coalesce(tool, '?') HAVING errs > 0 ORDER BY errs DESC LIMIT 6",
                (cutoff,),
            )
        ]
        tool_err = {
            "total": total_out,
            "errors": errs,
            "error_rate_pct": _pct(errs, total_out),
            "by_tool": by_tool,
        }

    return {
        "calls": calls,
        "startup_tokens_median": int(median(first_calls)) if first_calls else 0,
        "startup_sessions": len(first_calls),
        "calls_over_200k": summary["calls_over_200k"] or 0,
        "over_200k_input_share_pct": _pct(summary["in_over_200k"] or 0, summary["total_in"] or 0),
        "cold_cache_writes_over_50k": cold_row["n"] or 0,
        "cold_cache_write_tokens": cold_row["tok"] or 0,
        "cold_cache_write_share_pct": _pct(cold_row["tok"] or 0, summary["total_cache_write"] or 0),
        "post_compaction_cache_writes": cold_row["pc_n"],
        "post_compaction_cache_write_tokens": cold_row["pc_tok"],
        "compactions": len(comp_pre),
        "compaction_pre_tokens_median": int(median(comp_pre)) if comp_pre else 0,
        "compaction_duration_ms_median": int(median(comp_dur)) if comp_dur else 0,
        "real_tool_errors": tool_err,
    }


def audit(
    conn: sqlite3.Connection,
    days: int = 14,
    since: str | None = None,
    large_tokens: int = 100_000,
    huge_tokens: int = 250_000,
    cold_tokens: int = 80_000,
    short_gap_minutes: float = 5.0,
    long_gap_minutes: float = 15.0,
    top_tools: int = 8,
    heaviest_limit: int = 5,
) -> dict:
    cutoff = since or default_since(days)
    by_kind_rows = conn.execute(
        "SELECT role, kind, count(*) AS n, sum(coalesce(original_chars, length(text))) AS bytes, avg(coalesce(original_chars, length(text))) AS avg_ch "
        "FROM events WHERE ts >= ? GROUP BY role, kind ORDER BY bytes DESC",
        (cutoff,),
    ).fetchall()
    total_bytes = sum((r["bytes"] or 0) for r in by_kind_rows)
    by_kind = [
        {
            "role": r["role"],
            "kind": r["kind"],
            "events": r["n"],
            "mb": round((r["bytes"] or 0) / MB, 2),
            "share_pct": _pct(r["bytes"] or 0, total_bytes),
            "avg_chars": round(r["avg_ch"] or 0),
        }
        for r in by_kind_rows
    ]

    sess_row = conn.execute(
        "WITH per_s AS ("
        "  SELECT session_id, sum(coalesce(original_chars, length(text))) / 4.0 AS tok FROM events WHERE ts >= ? GROUP BY session_id"
        ") SELECT count(*) AS total, "
        "coalesce(sum(CASE WHEN tok > ? THEN 1 ELSE 0 END), 0) AS over_large, "
        "coalesce(sum(CASE WHEN tok > ? THEN 1 ELSE 0 END), 0) AS over_huge "
        "FROM per_s",
        (cutoff, large_tokens, huge_tokens),
    ).fetchone()
    total_sessions = sess_row["total"] or 0
    over_large = sess_row["over_large"] or 0
    over_huge = sess_row["over_huge"] or 0

    cold_rows = conn.execute(
        "WITH ordered AS ("
        "  SELECT session_id, ts, role, kind, "
        "         sum(coalesce(original_chars, length(text))) OVER (PARTITION BY session_id ORDER BY turn) / 4.0 AS cum_tok, "
        "         lag(ts) OVER (PARTITION BY session_id ORDER BY turn) AS prev_ts "
        "  FROM events WHERE ts >= ?"
        ") SELECT role, kind, "
        "  coalesce(sum(CASE WHEN (julianday(ts) - julianday(prev_ts)) * 1440.0 > ? THEN 1 ELSE 0 END), 0) AS over_short, "
        "  coalesce(sum(CASE WHEN (julianday(ts) - julianday(prev_ts)) * 1440.0 > ? THEN 1 ELSE 0 END), 0) AS over_long, "
        "  count(DISTINCT CASE WHEN (julianday(ts) - julianday(prev_ts)) * 1440.0 > ? THEN session_id END) AS sessions_long "
        "FROM ordered "
        "WHERE cum_tok > ? AND prev_ts IS NOT NULL AND role IN ('user', 'tool') "
        "GROUP BY role, kind",
        (cutoff, short_gap_minutes, long_gap_minutes, long_gap_minutes, cold_tokens),
    ).fetchall()
    cold_resumes = {
        "user": {"over_short_gap": 0, "over_long_gap": 0, "sessions_over_long_gap": 0},
        "tool": {"over_short_gap": 0, "over_long_gap": 0, "sessions_over_long_gap": 0},
    }
    for r in cold_rows:
        bucket = "user" if r["role"] == "user" and r["kind"] == "text" else "tool" if r["role"] == "tool" and r["kind"] == "tool_result" else None
        if bucket:
            cold_resumes[bucket]["over_short_gap"] += r["over_short"]
            cold_resumes[bucket]["over_long_gap"] += r["over_long"]
            cold_resumes[bucket]["sessions_over_long_gap"] += r["sessions_long"]

    tool_rows = conn.execute(
        "WITH results AS ("
        "  SELECT coalesce(r.original_chars, length(r.text)) AS len, "
        "    CASE WHEN r.call_id IS NULL THEN ("
        "      SELECT tool FROM events WHERE session_id=r.session_id AND turn=r.turn-1 AND kind='tool_use'"
        "    ) ELSE ("
        "      SELECT tool FROM events WHERE session_id=r.session_id AND call_id=r.call_id "
        "      AND turn<r.turn AND kind='tool_use' ORDER BY turn DESC LIMIT 1"
        "    ) END AS tool FROM events r WHERE r.kind='tool_result' AND r.ts >= ?"
        ") SELECT tool, count(*) AS calls, sum(len) AS bytes, avg(len) AS avg_ch "
        "FROM results WHERE tool IS NOT NULL GROUP BY tool ORDER BY bytes DESC LIMIT ?",
        (cutoff, top_tools),
    ).fetchall()
    top_tool_list = [
        {
            "tool": r["tool"],
            "calls": r["calls"],
            "mb": round((r["bytes"] or 0) / MB, 2),
            "avg_chars": round(r["avg_ch"] or 0),
        }
        for r in tool_rows
    ]
    tool_result_bytes = sum((r["bytes"] or 0) for r in by_kind_rows if r["kind"] == "tool_result")

    heavy_rows = conn.execute(
        "WITH per_s AS ("
        "  SELECT session_id, count(*) AS events, round(sum(coalesce(original_chars, length(text))) / 4.0) AS est_tokens "
        "  FROM events WHERE ts >= ? GROUP BY session_id ORDER BY est_tokens DESC LIMIT ?"
        ") SELECT p.session_id, p.events, p.est_tokens, s.source, s.cwd, s.title "
        "FROM per_s p LEFT JOIN sessions s ON s.id = p.session_id ORDER BY p.est_tokens DESC",
        (cutoff, heaviest_limit),
    ).fetchall()
    heaviest = [
        {
            "session_id": r["session_id"],
            "source": r["source"],
            "cwd": r["cwd"],
            "title": r["title"],
            "events": r["events"],
            "est_tokens": int(r["est_tokens"] or 0),
        }
        for r in heavy_rows
    ]

    return {
        "window": {"since": cutoff, "days": days},
        "thresholds": {
            "large_tokens": large_tokens,
            "huge_tokens": huge_tokens,
            "cold_tokens": cold_tokens,
            "short_gap_minutes": short_gap_minutes,
            "long_gap_minutes": long_gap_minutes,
        },
        "api_usage": _audit_api_usage(conn, cutoff),
        "sessions": {
            "total": total_sessions,
            "over_large": over_large,
            "over_large_pct": _pct(over_large, total_sessions),
            "over_huge": over_huge,
            "over_huge_pct": _pct(over_huge, total_sessions),
        },
        "cold_resumes": cold_resumes,
        "total_mb": round(total_bytes / MB, 2),
        "tool_result_mb": round(tool_result_bytes / MB, 2),
        "tool_result_share_pct": _pct(tool_result_bytes, total_bytes),
        "by_kind": by_kind,
        "top_tools": top_tool_list,
        "heaviest_sessions": heaviest,
    }


def format_report(r: dict) -> str:
    t = r["thresholds"]
    s = r["sessions"]
    cu = r["cold_resumes"]["user"]
    ct = r["cold_resumes"]["tool"]
    lines = [
        f"agent-memory audit (since {r['window']['since']}, total transcript {r['total_mb']} MB)",
    ]
    api = r.get("api_usage")
    if api:
        err = api["real_tool_errors"]
        lines.extend([
            "",
            "Real API usage (Claude transcripts):",
            f"  API calls: {api['calls']:,} | Median startup tokens (call 1): {api['startup_tokens_median']:,} ({api['startup_sessions']} sessions)",
            f"  Input tokens spent above 200k context: {api['over_200k_input_share_pct']}% ({api['calls_over_200k']:,} calls)",
            f"  Mid-session cold cache writes (>50k tok, not after a compaction): {api['cold_cache_writes_over_50k']:,} calls ({api['cold_cache_write_tokens']:,} tok, {api['cold_cache_write_share_pct']}% of cache writes)",
            f"  Cache rebuilds right after a compaction: {api['post_compaction_cache_writes']:,} calls ({api['post_compaction_cache_write_tokens']:,} tok)",
            f"  Compactions: {api['compactions']:,} (median pre-compact {api['compaction_pre_tokens_median']:,} tok, median {api['compaction_duration_ms_median'] / 1000:.1f}s)",
            f"  Real tool error rate (is_error): {err['error_rate_pct']}% ({err['errors']:,} of {err['total']:,})",
        ])
        if err["by_tool"]:
            top_e = ", ".join(f"{x['tool']} {x['error_rate_pct']}% ({x['errors']})" for x in err["by_tool"][:4])
            lines.append(f"  Errors by tool: {top_e}")
    lines.extend([
        "",
        "Transcript scorecard (all sources):",
        f"  1. Sessions over {t['large_tokens'] // 1000}k / {t['huge_tokens'] // 1000}k est lifetime tokens: "
        f"{s['over_large']} ({s['over_large_pct']}%) / {s['over_huge']} ({s['over_huge_pct']}%) of {s['total']}",
        f"  2. Gap resumes by user (>{t['long_gap_minutes']:g}m at >{t['cold_tokens'] // 1000}k): "
        f"{cu['over_long_gap']} events across {cu['sessions_over_long_gap']} sessions "
        f"(>{t['short_gap_minutes']:g}m: {cu['over_short_gap']})",
        f"  3. Gap resumes by tool (>{t['short_gap_minutes']:g}m / >{t['long_gap_minutes']:g}m at >{t['cold_tokens'] // 1000}k): "
        f"{ct['over_short_gap']} / {ct['over_long_gap']} events (sessions >{t['long_gap_minutes']:g}m: {ct['sessions_over_long_gap']})",
        f"  4. Tool result volume: {r['tool_result_mb']} MB ({r['tool_result_share_pct']}% of all transcript text)",
    ])
    if r["top_tools"]:
        lines.extend(["", "Top tools by tool_result size:"])
        for item in r["top_tools"]:
            lines.append(
                f"  {item['tool']:<32} {item['mb']:>7.2f} MB  ({item['calls']:>6} calls, avg {item['avg_chars']:>5} chars)"
            )
    if r["heaviest_sessions"]:
        lines.extend(["", "Heaviest sessions (lifetime text):"])
        for item in r["heaviest_sessions"]:
            label = item["title"] or item["cwd"] or item["session_id"]
            lines.append(
                f"  {item['est_tokens']:>9,} est tok  {item['source'] or '?':<7} {item['session_id'][:12]}  {label}"
            )
    return "\n".join(lines)
