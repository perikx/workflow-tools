# workflow-tools

Keep the same rules and skills when you switch between Claude Code, Codex, Gemini CLI, Antigravity, OpenCode and Mistral Vibe.

Keep [private rules](GUIDE.md#your-private-layer) outside the shared checkout.

[Windows setup](docs/setup.md) | [Builds in the terminal](tools/pool/README.md#terminal)

## Quick start

The installer requires Git and Node.js 22 or newer.

```sh
git clone https://github.com/perikx/workflow-tools.git
cd workflow-tools
node install.mjs          # Preview changes
node install.mjs --apply  # Install rules and five skills
node install.mjs --check  # Check for drift
```

Keep the checkout. The skill links point into it.

## Tools you can use separately

- [Agent Memory](tools/agent-memory/README.md) searches local Claude Code and Codex sessions.
- [Build pool](tools/pool/README.md) runs CI on your computers and can merge tested branches overnight.
- [Resource limits](tools/pool/RESOURCES.md) keep jobs within RAM, disk and time budgets.
- [quiet-run](tools/quiet-run/README.md) gives the agent a short test summary and saves the full log.
- [test-guard](tools/test-guard/README.md) flags test removals and skips without a written reason.
- [phase-runner](tools/phase-runner/README.md) runs build, test and fix steps in fresh agent sessions.

Optional flags for `--apply` add [Claude Code hooks](tools/claude-hooks/README.md) (`--hooks`) or [eight third-party skills](GUIDE.md#third-party-skills) (`--external`).

[Full guide](GUIDE.md) | [Update or uninstall](GUIDE.md#install) | [Licenses](GUIDE.md#license)
