# Set up a computer

On Windows, download [setup.ps1](../setup.ps1) and run it in PowerShell. Use a standard account with WinGet. The examples assume the script is in the current folder. Run one command per computer.

| Role | Command |
| --- | --- |
| Developer with Codex and Claude Code | `.\setup.ps1 -Agent Both -Hooks -AutoSync` |
| Build worker without agent settings | `.\setup.ps1 -Role Worker -AutoSync` |
| Coordinator with Codex and your own pool config | `.\setup.ps1 -Role Coordinator -Agent Codex -PoolConfig "$HOME\pool.json" -AutoSync` |

Start with Developer. Use `-Preview` to print the selected options without making changes. Setup installs missing Git and Node.js through WinGet, then clones main into `~/workspace/workflow-tools`. Accept package prompts if you want to proceed. Upgrade older runtimes before setup. Use `-Destination` for a dedicated checkout. Keep it separate from development branches.

The default uses existing CLI folders. Use `-Agent Codex`, `-Agent Claude` or `-Agent Both` to install missing commands globally with npm and create their config folders. Sign in to each client yourself. Use `-External` for pinned external skills and `-Local` for an existing private rules folder. Setup stops at conflicts. [Review installer behavior](../GUIDE.md#what-the-installer-changes).

## Connect workers

Worker and Coordinator also install Python if the launcher is missing and install psutil for the current user. A coordinator can run locally before you add a second machine. Copy [example.json](../tools/pool/example.json) to your home folder as pool.json. Replace the repository URL, base and test commands. Set your Git identity and access. Add trusted SSH aliases only after you verify login and the host keys. On Windows workers set POOL_REMOTE_PYTHON on the coordinator to the Python command available over SSH, for example `python`. Use the same interpreter that has psutil.

From the checkout run:

```powershell
py -3 tools/pool/pool.py --config "$HOME\pool.json" dashboard --watch
```

Press Ctrl+C to leave the live view. Omit `--watch` for one report. Start with a [test run](../tools/pool/README.md) on a trusted branch. Configure overnight merges separately. Setup never enables pushes, opens SSH, copies credentials or starts [Agent Memory](../tools/agent-memory/README.md).

## Updates

`-AutoSync` creates a per-user Windows task. It runs after five minutes and then hourly while the user is signed in. Only enable this if you trust future code on upstream main. The task fetches the public repository, fast-forwards a clean main branch, applies the remembered installer settings and checks them. Workers use `--tools-only`. Local edits, a different remote, divergence or an installer conflict stop the run. A failed install can leave the checkout updated. Fix the issue and rerun `node sync.mjs`.

The task does not sync local transcripts, passwords, private repositories or CLI versions. It reads private rules already present on that machine. Use persistent environment settings for custom CLI homes. To remove the task, run `.\setup.ps1 -DisableSync` with the original destination before uninstalling. To see the latest result, use Task Scheduler and look for WorkflowToolsSync followed by your user name.

On Linux, WSL and macOS use the [manual installer](../GUIDE.md#install). Schedule `node /absolute/path/to/sync.mjs` with your own scheduler in each environment. Use the full path to Node. For a shared Windows and WSL checkout, stagger updates and keep separate home directories.
