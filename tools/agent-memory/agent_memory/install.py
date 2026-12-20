import json
import os
import re
import sys
import tempfile
import tomllib
from pathlib import Path

from .server import default_url

NAME = "agent-memory"


def server_entry() -> dict:
    env = {"PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    if "AGENT_MEMORY_ONLY_ROOTS" in os.environ:
        from .parse import source_roots
        if not all(folder.is_absolute() for _, folder in source_roots()):
            raise ValueError("Use absolute paths to register transcript folders")
    for name in ("AGENT_MEMORY_ONLY_ROOTS", "AGENT_MEMORY_DB"):
        if os.environ.get(name):
            env[name] = os.environ[name]
    return {
        "command": sys.executable,
        "args": ["-P", "-m", "agent_memory", "serve"],
        "env": env,
    }


def _atomic_write(path: Path, text: str) -> None:
    if path.is_symlink():
        raise ValueError("Specify a regular config file")
    if path.exists():
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".before-memory-", delete=False) as backup:
            backup.write(path.read_bytes())
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as tmp:
        tmp.write(text)
    os.replace(tmp.name, path)


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Remove duplicate keys from the config before registration")
    return result


def claude(config: Path, check: bool, url: str | None = None) -> str:
    want = {"type": "http", "url": url} if url else {"type": "stdio", **server_entry()}
    data = json.loads(config.read_text(encoding="utf-8"), object_pairs_hook=unique_keys) if config.exists() else {}
    if data.get("mcpServers", {}).get(NAME) == want:
        return "ok"
    if check:
        return "MISSING (run install without --check)"
    data.setdefault("mcpServers", {})[NAME] = want
    _atomic_write(config, json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False))
    return "written"


def _toml_str(value: str) -> str:
    return "'" + value + "'" if "'" not in value else json.dumps(value)


def codex_block(url: str | None = None) -> str:
    if url:
        return f"[mcp_servers.{NAME}]\nurl = {_toml_str(url)}\n"
    e = server_entry()
    args = ", ".join(json.dumps(a) for a in e["args"])
    env = "\n".join(f"{k} = {_toml_str(v)}" for k, v in e["env"].items())
    return (f"[mcp_servers.{NAME}]\ncommand = {_toml_str(e['command'])}\nargs = [{args}]\n\n"
            f"[mcp_servers.{NAME}.env]\n{env}\n")


BLOCK_RE = re.compile(r"(?ms)^\[mcp_servers\.agent-memory(?:\.env)?\]\r?\n.*?(?=^\[(?!mcp_servers\.agent-memory\.env\])|\Z)")


def codex(config: Path, check: bool, url: str | None = None) -> str:
    text = config.read_text(encoding="utf-8") if config.exists() else ""
    want = codex_block(url=url)
    current = "".join(m.group(0) for m in BLOCK_RE.finditer(text))
    if current.replace("\r\n", "\n").strip() == want.strip():
        return "ok"
    if check:
        return "MISSING (run install without --check)"
    rest = BLOCK_RE.sub("", text).rstrip("\r\n")
    updated = (rest + "\n\n" if rest else "") + want
    before, after = tomllib.loads(text), tomllib.loads(updated)
    for data in (before, after):
        entry = data.setdefault("mcp_servers", {}).setdefault(NAME, {})
        for key in ("command", "args", "env", "url"):
            entry.pop(key, None)
    if before != after:
        raise ValueError("Keep the existing server settings and register manually")
    _atomic_write(config, updated)
    return "written"


def main(claude_configs: list[str], codex_configs: list[str], check: bool, use_http: bool = False, url: str | None = None) -> int:
    import sqlite3
    try:
        sqlite3.connect(":memory:").execute("CREATE VIRTUAL TABLE t USING fts5(x)")
    except sqlite3.OperationalError:
        print(f"MISSING (this Python has no SQLite FTS5)\tpython\t{sys.executable}")
        return 1
    target_url = url or (default_url() if use_http else None)
    bad = 0
    for kind, fn, paths in (("Claude Code", claude, claude_configs), ("Codex", codex, codex_configs)):
        for p in paths:
            state = fn(Path(p), check, url=target_url)
            bad += state != "ok" and state != "written"
            print(f"{state}\tagent-memory MCP: {kind}\t{p}")
    return 1 if bad else 0
