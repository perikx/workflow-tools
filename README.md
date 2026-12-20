# workflow-tools

Install shared rules and skills for Codex, Claude Code, Gemini CLI, Antigravity, OpenCode and Mistral Vibe.

## Windows

Run this in PowerShell with WinGet.

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/perikx/workflow-tools/main/setup.ps1))) -Interactive
```

For one computer, choose **Standalone**. Select the agents you use. Move with the arrow keys, select with Space and continue with Enter. Esc cancels.

1. Choose **Berry review team** for a task with separate checks. Claude Code or Codex can do all five jobs. With both, accept the suggested roles or change each one.
2. Choose **Agent Memory** for local search. Select which agents can access the index, if any. Review the settings and apply them.
3. Sign in if needed. In your project, run `workflow.cmd` and choose **Open an agent** or **Start a review task**.

| Command Prompt | PowerShell | Use |
| --- | --- | --- |
| `workflow` | `workflow.cmd` | Show settings and start work |
| `workflow setup` | `workflow.cmd setup` | Change settings |
| `workflow status` | `workflow.cmd status` | See computers and jobs |

Keep the checkout. The command and skill links use it. [Berry review roles](tools/berry/README.md) and [Agent Memory](docs/setup.md#agent-memory) are optional and off by default.

[Pair computers and configure builds](docs/setup.md) | [Private rules](GUIDE.md#your-private-layer) | [Linux, macOS and manual setup](GUIDE.md#install) | [All tools](GUIDE.md)
