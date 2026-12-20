import argparse
import json
import sys
import time

from . import store


def main(argv=None):
    ap = argparse.ArgumentParser(prog="agent-memory")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("serve", help="run the MCP server on stdio")
    daemon = sub.add_parser("daemon", help="run the shared local Streamable HTTP MCP daemon")
    daemon.add_argument("--host", choices=["127.0.0.1"], default="127.0.0.1", help="loopback bind address")
    daemon.add_argument("--port", type=int, default=None, help="TCP port (default 47191 or AGENT_MEMORY_PORT)")
    daemon.add_argument("--no-ingest", action="store_true", help="disable the background ingest loop")
    health = sub.add_parser("health", help="check whether the shared HTTP daemon answers")
    health.add_argument("--port", type=int, default=None, help="TCP port (default 47191 or AGENT_MEMORY_PORT)")
    ing = sub.add_parser("ingest", help="index new transcript lines")
    ing.add_argument("--budget", type=float, default=None, help="stop after this many seconds")
    s = sub.add_parser("search", help="search all layers")
    s.add_argument("query")
    s.add_argument("--limit", type=int, default=10)
    sub.add_parser("describe")
    sub.add_parser("hot", help="print the L0 facts")
    aud = sub.add_parser("audit", help="score context bloat and cold resumes")
    aud.add_argument("--days", type=int, default=14, help="number of days to scan")
    aud.add_argument("--since", default=None, help="ISO date cutoff, e.g. 2026-12-01")
    aud.add_argument("--json", action="store_true", help="print raw JSON instead of a table")
    bf = sub.add_parser("backfill-usage", help="backfill real API usage, compactions, tool errors and missing pointers")
    bf.add_argument("--days", type=int, default=14, help="scan files modified within this many days (0 for all)")
    sub.add_parser("checkpoint", help="checkpoint and truncate the SQLite WAL file")
    inst = sub.add_parser("install", help="register the MCP server with this Python")
    inst.add_argument("--claude-config", action="append", default=[], help="a .claude.json file")
    inst.add_argument("--codex-config", action="append", default=[], help="a Codex config.toml file")
    inst.add_argument("--http", action="store_true", help="register the shared local HTTP daemon URL instead of stdio")
    inst.add_argument("--url", default=None, help="register a custom Streamable HTTP MCP URL")
    inst.add_argument("--check", action="store_true", help="change nothing, exit 1 when an entry is missing")
    args = ap.parse_args(argv)

    if args.cmd == "install":
        from .install import main as install
        sys.exit(install(args.claude_config, args.codex_config, args.check, use_http=args.http, url=args.url))

    if args.cmd == "daemon":
        from .server import serve_http
        serve_http(host=args.host, port=args.port, background_ingest=not args.no_ingest)
        return

    if args.cmd == "health":
        from .server import health_check
        info = health_check(port=args.port)
        if not info:
            sys.exit(1)
        print(json.dumps(info))
        return

    if args.cmd == "serve":
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdin.reconfigure(encoding="utf-8")
            sys.stdout.reconfigure(encoding="utf-8")
        from .server import serve
        serve()
        return
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    conn = store.connect()
    if args.cmd == "ingest":
        t = time.monotonic()
        stats = store.ingest(conn, budget_seconds=args.budget,
                             progress=lambda i, n, e: print(f"{i}/{n} files, {e} events", file=sys.stderr, flush=True))
        stats["seconds"] = round(time.monotonic() - t, 1)
        print(json.dumps(stats))
    elif args.cmd == "search":
        out = {"facts": store.search_facts(conn, args.query), "pointers": store.search_pointers(conn, args.query, 5),
               "events": store.search_events(conn, args.query, args.limit)}
        print(json.dumps(out, ensure_ascii=False, indent=1))
    elif args.cmd == "describe":
        from .server import describe
        print(json.dumps(describe(conn), ensure_ascii=False, indent=1, default=str))
    elif args.cmd == "hot":
        for f in store.hot_facts(conn):
            print(f"[{f['id']}] {f['key']}: {f['value']}")
    elif args.cmd == "audit":
        from .audit import audit as run_audit, format_report
        report = run_audit(conn, days=args.days, since=args.since)
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=1))
        else:
            print(format_report(report))
    elif args.cmd == "backfill-usage":
        days = None if args.days <= 0 else args.days
        print(json.dumps(store.backfill_usage(conn, days=days)))
    elif args.cmd == "checkpoint":
        print(json.dumps(store.checkpoint(conn, "TRUNCATE")))


if __name__ == "__main__":
    main()
