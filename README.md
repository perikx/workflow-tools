# workflow-tools

Install shared rules and skills for Codex, Claude Code, Gemini CLI, Antigravity, OpenCode and Mistral Vibe.

## Windows

Run this in PowerShell with WinGet.

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/perikx/workflow-tools/main/setup.ps1))) -Interactive
```

For one computer, choose **Standalone**. Use the arrow keys to move, Space to select and Enter to continue. Review the settings before you apply them. Esc cancels.

| Command Prompt | PowerShell | Use |
| --- | --- | --- |
| `workflow` | `workflow.cmd` | Show settings |
| `workflow setup` | `workflow.cmd setup` | Change settings |
| `workflow status` | `workflow.cmd status` | See computers and jobs |

Keep the checkout. The command and skill links use it. Sign in to your agents separately.

Choose [Berry review roles](tools/berry/README.md) for a change with independent checks or [Agent Memory](docs/setup.md#agent-memory) to share a local index between agents. Both start off.

[Pair computers and configure builds](docs/setup.md) | [Private rules](GUIDE.md#your-private-layer) | [Linux, macOS and manual setup](GUIDE.md#install) | [All tools](GUIDE.md)
