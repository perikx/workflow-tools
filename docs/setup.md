# Set up a computer

Run the [Windows command](../README.md#windows) once per computer. It runs the public PowerShell script, installs missing Git and Node.js with WinGet and downloads the checkout to `~/workspace/workflow-tools`. These steps happen before the wizard. Cancel before you apply to keep your settings unchanged. PowerShell reserves the word `workflow`, so use `workflow.cmd` there.

## Choose a role

| Role | Use |
| --- | --- |
| Standalone | Keep agents and builds local. |
| Main computer | Coordinate builds and invite computers. |
| Build worker | Prepare Python and check resources. Leave agents alone. |
| Development laptop | Use local agents and accept an invitation. |

Setup adds the command folder to your user PATH. It installs missing agent commands with npm or uv for Vibe. Gemini CLI and Antigravity share one rules folder. Deselecting an agent stops wizard updates for it and keeps its files. The installer keeps your existing private layer. Keep custom home variables persistent.

## Start work

After you apply the settings, the wizard checks local Claude Code and Codex accounts. Choose **Manage sign-in** to use the agent's login command. The provider can require a browser. Setup does not copy credentials. For Gemini CLI, OpenCode and Mistral Vibe, sign in inside the agent.

Run `workflow.cmd` from your project. **Open an agent** starts one selected program. **Start a review task** uses your saved team. Choose **Change settings** to change roles or access. Use `workflow.cmd info` for a plain summary or `workflow.cmd accounts` to check accounts.

## Pair computers

Use an existing, trusted SSH account on the main computer. The other computer needs OpenSSH, a working login key and the verified host key in known_hosts. The SSH session must start in the account's home with Node on PATH and the default checkout. Only use computers you trust with shell access to this account.

1. Select **Invite a computer** on the main computer or run `workflow.cmd invite`. Choose which agent names to share.
2. Select **Pair with a main computer** on the worker or laptop or run `workflow.cmd pair`. Enter the SSH alias and paste the code within five minutes.
3. Check both device lists with `workflow.cmd status`. A laptop can review and apply the shared list. Workers receive no agent list.

One code permits one exchange. SSH authenticates the account and host. The devices record each other's name, role and random ID. The list records past pairings, not current availability. No keys, transcripts, rules, project files or build permissions transfer. Setup opens no ports. To share new selections, issue another code.

## Options

### Agent Memory

Select **Agent Memory** to index local Claude and Codex logs in plaintext, including any secrets in them. Run `workflow.cmd memory "search text"` to refresh and search the index. Turning it off keeps the database in `~/.workflow-tools/workstation-memory.db`. Setup does not open a port.

Leave the access list empty for local search only. Select Claude Code or Codex to attach the index to sessions that Workflow starts with that client, including review roles. This grants access to the entire index. The list controls which clients get access, not which logs go into the index. It leaves your existing client settings and other memory connections unchanged.

For other MCP clients, choose one of these methods.

* For a trusted MCP client, set the command to `node.exe`. Use the full path to `workflow.mjs` in your setup checkout as the first argument and `memory-mcp` as the second. This uses standard input and output. Each client starts its own process with the same index.
* To share one process, run `workflow.cmd memory-server` and confirm. Use the printed HTTP address for this session only. Any program on this computer can read the index and change facts without a login. Press Ctrl+C to stop the server.

Clients can send results to their model providers. Stop running clients and servers before you disable memory. Pairing never transfers this index. See [Agent Memory](../tools/agent-memory/README.md) for source folders and retention.

### Berry review roles

Select **Berry review team**. With Claude Code and Codex, accept the suggested team or choose who writes code, tests, finds bugs, verifies results and fixes failures. If you select only one of these agents, it takes each role in a separate session. Run `workflow.cmd berry check` to check account status. Review [the roles and provider requirements](../tools/berry/README.md) first.

### Updates and builds

**Automatic updates** run hourly on a clean main checkout. They apply rules only to selected agents. Use setup to turn them off.

**Build Pool** can check workflow-tools locally. For your own project, choose a trusted [pool file](../tools/pool/README.md). List remote workers only after you verify SSH access from the main computer. Confirm them separately. The wizard uses `py` on remote Windows workers. Set `POOL_REMOTE_PYTHON` for another interpreter. Only use trusted code and commands without credentials. A change to this file requires another review in setup.

Commit and push your changes before you use **Build Pool** in the menu. Check the listed project and base branch. Use `workflow.cmd run branch-name` for one check or `workflow.cmd status --watch` for the live dashboard. **Night merges** default to off. On the main computer, choose a pool file with `allow_merge` set to true and select the 01:05 task. It pushes tested commits from `workflow.cmd queue branch-name` directly to the base branch without checking PR reviews. Turn it off in setup before uninstalling.

## Scripted setup

For automation, download [setup.ps1](../setup.ps1) and use the original flags below. These skip the wizard and its launcher.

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

Press Ctrl+C to leave the live view. Omit `--watch` for one report. Start with a [test run](../tools/pool/README.md) on a trusted branch. The scripted flags do not enable pushes, open SSH or start [Agent Memory](../tools/agent-memory/README.md).

## Updates

`-AutoSync` creates a per-user Windows task. It runs after five minutes and then hourly while the user is signed in. Only enable this if you trust future code on upstream main. The task fetches the public repository, fast-forwards a clean main branch, applies the remembered installer settings and checks them. Workers use `--tools-only`. Local edits, a different remote, divergence or an installer conflict stop the run. A failed install can leave the checkout updated. Fix the issue and rerun `node sync.mjs`.

The task does not sync local transcripts, passwords, private repositories or CLI versions. It reads private rules already present on that machine. Use persistent environment settings for custom CLI homes. To remove the task, run `.\setup.ps1 -DisableSync` with the original destination before uninstalling. To see the latest result, use Task Scheduler and look for WorkflowToolsSync followed by your user name.

On Linux, WSL and macOS use the [manual installer](../GUIDE.md#install). Schedule `node /absolute/path/to/sync.mjs` with your own scheduler in each environment. Use the full path to Node. For a shared Windows and WSL checkout, stagger updates and keep separate home directories.
