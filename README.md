# workflow-tools

Shared rules, skills, review workflows, local session memory and CI tools for Codex, Claude Code, Gemini CLI, Antigravity, OpenCode and Mistral Vibe.

Keep [private rules](GUIDE.md#your-private-layer) outside the shared checkout. Requires Git and Node.js 22 or newer, with no npm packages.

## What is included

- **Shared rules and skills** ([rules/AGENTS.md](rules/AGENTS.md), [GUIDE.md](GUIDE.md)): one instruction set and five skills (`bug-hunter`, `security-audit`, `asvs`, `ci-speed-audit`, `pause-handoff`). The installer tracks owned files, checks for drift and verifies third-party skill checkouts by file hash.
- **Berry review roles** ([tools/berry/README.md](tools/berry/README.md)): splits a task across fresh sessions for Implement, Tests, read-only Hunt (no shell or edit tools), Verify and Fix.
- **Agent Memory** ([tools/agent-memory/README.md](tools/agent-memory/README.md)): local append-only SQLite and FTS5 index over Claude Code and Codex transcripts, exposed over MCP with source event links.
- **Guardrails** ([tools/test-guard/README.md](tools/test-guard/README.md), [tools/claude-hooks/README.md](tools/claude-hooks/README.md)): flags removed, skipped or weakened tests without a written reason, and stops force pushes, production deploys and home-folder deletes in Claude Code.
- **Build pool and wrappers** ([tools/pool/README.md](tools/pool/README.md), [tools/quiet-run/README.md](tools/quiet-run/README.md), [tools/phase-runner/README.md](tools/phase-runner/README.md)): runs CI on local machines within RAM and time budgets, merges tested commits overnight, and returns short build summaries while keeping full logs on disk.

## Quick start (Linux, macOS, Windows)

```sh
git clone https://github.com/perikx/workflow-tools.git
cd workflow-tools
node install.mjs          # Preview changes
node install.mjs --apply  # Install rules and five skills
node install.mjs --check  # Check for drift
```

Optional flags for `--apply`: `--hooks` adds [Claude Code hooks](tools/claude-hooks/README.md), `--external` installs pinned [third-party skills](GUIDE.md#third-party-skills).

Keep the checkout. The command and skill links point into it.

## Windows interactive setup

Clone the repository, inspect [setup.ps1](setup.ps1), then run the interactive wizard in PowerShell:

```powershell
git clone https://github.com/perikx/workflow-tools.git "$HOME\workspace\workflow-tools"
& "$HOME\workspace\workflow-tools\setup.ps1" -Interactive
```

For one computer, choose **Standalone** and select your agents. [Berry review roles](tools/berry/README.md) and [Agent Memory](docs/setup.md#agent-memory) are optional and off by default.

| Command Prompt | PowerShell | Use |
| --- | --- | --- |
| `workflow` | `workflow.cmd` | Show settings and start work |
| `workflow setup` | `workflow.cmd setup` | Change settings |
| `workflow status` | `workflow.cmd status` | See computers and jobs |

[Pair computers and configure builds](docs/setup.md) | [Full guide](GUIDE.md) | [Review standard](REVIEW.md) | [License](LICENSE)
