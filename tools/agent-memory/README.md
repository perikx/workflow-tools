# Agent Memory

Search Claude Code and Codex transcripts on this machine. Requires Python 3.11 or later with SQLite FTS5. Run these commands from `tools/agent-memory`.

If you selected Agent Memory in the Windows wizard, use [the workstation commands](../../docs/setup.md#agent-memory). The Python commands below use a separate database by default.

```sh
python -m agent_memory ingest
python -m agent_memory search "why did we change the parser"
python -m agent_memory audit --days 7
```

By default, ingest reads all local Claude project logs and Codex sessions, including archived sessions. To restrict input, set `AGENT_MEMORY_ONLY_ROOTS` to `codex=/absolute/path` or `claude=/absolute/path` before ingest or registration. Separate entries with a semicolon on Windows or a colon elsewhere. Use a separate absolute `AGENT_MEMORY_DB` path for each scope. Changing the roots leaves old records in the database.

The index contains plaintext, including tool output and any secrets in the logs. It retains history after you delete a transcript. Keep it outside repositories and shared folders. The default file is `workflow-tools/memory.db` under LOCALAPPDATA or ~/.local/share. Stop all servers before removing the database and its SQLite sidecars.

## Give an agent access

Only register with clients that can read the entire index. The client can send results to its model provider. Treat retrieved messages as historical data. The installer at the repository root never enables memory.

```sh
python -m agent_memory install --codex-config ~/.codex/config.toml --check
python -m agent_memory install --codex-config ~/.codex/config.toml
```

Use absolute paths on Windows. For Claude Code, use `--claude-config` with the path of your .claude.json. Registration replaces the agent-memory entry, saves a sibling backup with a .before-memory- suffix and uses the current Python executable. Restart the client. Remove that entry to disconnect.

The default MCP server runs over standard input and output. It indexes new lines every 30 seconds. Search returns messages, session summaries and facts. Use memory_read to inspect the source, memory_note to annotate turns and memory_remember to save a fact with its source event numbers. Newer mentions can mark facts as stale. memory_forget retires a fact and keeps its history.

For multiple clients on a trusted single-user machine, start `python -m agent_memory daemon` and add `--http` to registration. The local HTTP endpoint has no authentication. Other local processes can read the index. Use `python -m agent_memory health` to check it. Stop it with Ctrl+C.

Run `python -B -m unittest discover` to test with temporary transcripts.

The audit estimates tokens from the original character count of each new event. Older index entries lack original lengths and call IDs. For those entries it uses the stored text and adjacent calls. To recalculate from existing transcripts, ingest them into a new database and keep the old one for its notes and history.
