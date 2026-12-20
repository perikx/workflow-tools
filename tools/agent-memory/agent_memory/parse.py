import json
import os
from dataclasses import dataclass, field
from pathlib import Path

MAX_EVENT_CHARS = 50_000


@dataclass
class Event:
    role: str
    kind: str
    text: str
    ts: str | None = None
    tool: str | None = None
    call_id: str | None = None
    original_chars: int = field(init=False)

    def __post_init__(self):
        self.original_chars = len(self.text)
        self.text = _clip(self.text)


@dataclass
class ApiCall:
    message_id: str
    ts: str | None
    model: str | None
    input_tokens: int
    cache_read_tokens: int
    cache_write_tokens: int
    output_tokens: int

    @property
    def total_input_tokens(self) -> int:
        return self.input_tokens + self.cache_read_tokens + self.cache_write_tokens


@dataclass
class Compaction:
    ts: str | None
    trigger: str | None
    pre_tokens: int | None
    post_tokens: int | None
    duration_ms: int | None
    line_uid: str | None


@dataclass
class LineResult:
    events: list[Event] = field(default_factory=list)
    cwd: str | None = None
    title: str | None = None
    line_uid: str | None = None
    api_call: ApiCall | None = None
    compaction: Compaction | None = None
    tool_uses: list[tuple[str, str, str | None]] = field(default_factory=list)
    tool_results: list[tuple[str, str | None, bool, int]] = field(default_factory=list)


def source_roots() -> list[tuple[str, Path]]:
    if "AGENT_MEMORY_ONLY_ROOTS" in os.environ:
        roots = []
        for item in os.environ["AGENT_MEMORY_ONLY_ROOTS"].split(os.pathsep):
            source, _, folder = item.partition("=")
            if source not in PARSERS or not folder or not Path(folder).is_dir():
                raise ValueError("Set AGENT_MEMORY_ONLY_ROOTS to existing claude= or codex= folders")
            roots.append((source, Path(folder)))
        return roots
    home = Path.home()
    roots: list[tuple[str, Path]] = []
    claude_dirs = set(home.glob(".claude*"))
    if os.environ.get("CLAUDE_CONFIG_DIR"):
        claude_dirs.add(Path(os.environ["CLAUDE_CONFIG_DIR"]))
    for d in sorted(claude_dirs):
        if (d / "projects").is_dir():
            roots.append(("claude", d / "projects"))
    codex = Path(os.environ.get("CODEX_HOME", home / ".codex"))
    for sub in ("sessions", "archived_sessions"):
        if (codex / sub).is_dir():
            roots.append(("codex", codex / sub))
    extra = os.environ.get("AGENT_MEMORY_EXTRA_ROOTS")
    if extra:
        for item in extra.split(os.pathsep):
            source, _, path = item.partition("=")
            if path and Path(path).is_dir():
                roots.append((source, Path(path)))
    return roots


def session_id_for(source: str, path: Path) -> str:
    if source == "codex":
        stem = path.stem
        return stem[-36:] if len(stem) >= 36 else stem
    if path.parent.name == "subagents":
        return f"{path.parent.parent.name}/{path.stem}"
    return path.stem


def _clip(text: str) -> str:
    if len(text) <= MAX_EVENT_CHARS:
        return text
    return text[:MAX_EVENT_CHARS] + f"\n[clipped: {len(text) - MAX_EVENT_CHARS} more chars, use verbatim read]"


def _flatten(content) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                t = item.get("type")
                if t in ("text", "input_text", "output_text"):
                    parts.append(item.get("text", ""))
                elif t in ("image", "input_image"):
                    parts.append("[image]")
                elif t == "tool_reference":
                    parts.append(f"[tool {item.get('tool_name')}]")
                elif "text" in item:
                    parts.append(str(item["text"]))
        return "\n".join(p for p in parts if p)
    if isinstance(content, dict):
        return _flatten([content])
    return str(content)


def _dump(value) -> str:
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def _int_or_none(value) -> int | None:
    if value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def parse_claude(d: dict) -> LineResult:
    r = LineResult(cwd=d.get("cwd"), line_uid=d.get("uuid"))
    t = d.get("type")
    ts = d.get("timestamp")
    if t == "custom-title":
        r.title = d.get("customTitle")
        return r
    if t == "agent-name":
        r.title = d.get("agentName")
        return r
    if t == "pr-link" and d.get("prUrl"):
        r.events.append(Event("system", "link", f"PR {d['prUrl']}", ts))
        return r
    if t == "system" and d.get("subtype") == "compact_boundary":
        meta = d.get("compactMetadata") or {}
        if isinstance(meta, dict):
            r.compaction = Compaction(
                ts=ts,
                trigger=meta.get("trigger"),
                pre_tokens=_int_or_none(meta.get("preTokens")),
                post_tokens=_int_or_none(meta.get("postTokens")),
                duration_ms=_int_or_none(meta.get("durationMs")),
                line_uid=d.get("uuid"),
            )
        return r
    if t not in ("user", "assistant"):
        return r
    msg = d.get("message") or {}
    if not isinstance(msg, dict):
        return r
    if t == "assistant" and msg.get("id") and isinstance(msg.get("usage"), dict):
        u = msg["usage"]
        r.api_call = ApiCall(
            message_id=str(msg["id"]),
            ts=ts,
            model=msg.get("model"),
            input_tokens=int(u.get("input_tokens") or 0),
            cache_read_tokens=int(u.get("cache_read_input_tokens") or 0),
            cache_write_tokens=int(u.get("cache_creation_input_tokens") or 0),
            output_tokens=int(u.get("output_tokens") or 0),
        )
    role = msg.get("role") or t
    content = msg.get("content")
    if isinstance(content, str):
        if content.strip():
            r.events.append(Event(role, "text", content, ts))
        return r
    for item in content or []:
        if not isinstance(item, dict):
            continue
        it = item.get("type")
        if it == "text" and item.get("text", "").strip():
            r.events.append(Event(role, "text", item["text"], ts))
        elif it == "thinking" and item.get("thinking", "").strip():
            r.events.append(Event(role, "thinking", item["thinking"], ts))
        elif it == "tool_use":
            name = item.get("name")
            r.events.append(Event(role, "tool_use", _dump(item.get("input")), ts, name, item.get("id")))
            if item.get("id") and name:
                r.tool_uses.append((str(item["id"]), str(name), ts))
        elif it == "tool_result":
            flat = _flatten(item.get("content"))
            r.events.append(Event("tool", "tool_result", flat, ts, call_id=item.get("tool_use_id")))
            if item.get("tool_use_id"):
                r.tool_results.append((str(item["tool_use_id"]), ts, bool(item.get("is_error")), len(flat)))
    return r


def parse_codex(d: dict) -> LineResult:
    r = LineResult()
    t = d.get("type")
    p = d.get("payload") or {}
    ts = d.get("timestamp")
    if t in ("session_meta", "turn_context") and isinstance(p, dict):
        r.cwd = p.get("cwd")
        return r
    if t != "response_item" or not isinstance(p, dict):
        return r
    pt = p.get("type")
    if pt == "message":
        role = p.get("role")
        if role not in ("user", "assistant"):
            return r
        text = _flatten(p.get("content"))
        if text.strip():
            r.events.append(Event(role, "text", text, ts))
    elif pt == "reasoning":
        text = _flatten(p.get("summary"))
        if text.strip():
            r.events.append(Event("assistant", "thinking", text, ts))
    elif pt in ("function_call", "custom_tool_call", "local_shell_call", "web_search_call"):
        body = p.get("arguments") if pt == "function_call" else p.get("input") or p.get("action")
        r.events.append(Event("assistant", "tool_use", _dump(body), ts, p.get("name") or pt, p.get("call_id")))
    elif pt in ("function_call_output", "custom_tool_call_output"):
        out = p.get("output")
        if isinstance(out, dict):
            out = out.get("content") or out.get("output") or out
        r.events.append(Event("tool", "tool_result", _flatten(out) if not isinstance(out, dict) else _dump(out), ts, call_id=p.get("call_id")))
    return r


PARSERS = {"claude": parse_claude, "codex": parse_codex}
