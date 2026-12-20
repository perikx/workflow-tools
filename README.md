# workflow-tools

Keep the same rules and skills when you switch between Claude Code, Codex, Gemini CLI, Antigravity, OpenCode and Mistral Vibe.

For example, write your team's test policy once. The installer copies it into each agent's instructions and keeps your [private rules](GUIDE.md#your-private-layer) separate.

## Quick start

Requires Git and Node.js 22 or newer. No npm dependencies.

```sh
git clone https://github.com/perikx/workflow-tools.git
cd workflow-tools
node install.mjs          # Preview changes
node install.mjs --apply  # Install rules and five skills
node install.mjs --check  # Check for drift
```

Keep the checkout. The skill links point into it.

## Tools you can use separately

- [quiet-run](tools/quiet-run/README.md) gives the agent a short test summary and saves the full log.
- [test-guard](tools/test-guard/README.md) flags test removals and skips without a written reason.
- [phase-runner](tools/phase-runner/README.md) runs build, test and fix steps in fresh agent sessions.

Optional flags for `--apply` add [Claude Code hooks](tools/claude-hooks/README.md) (`--hooks`) or [eight third-party skills](GUIDE.md#third-party-skills) (`--external`).

[Full guide](GUIDE.md) | [Update or uninstall](GUIDE.md#install) | [Licenses](GUIDE.md#license)
