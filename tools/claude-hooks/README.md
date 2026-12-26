# claude-hooks

Three Claude Code hooks that enforce parts of the rules in code, not only in text. `node install.mjs --apply --hooks` adds them, and a deny list, to the `settings.json` of each Claude Code home that it finds. `--no-hooks` removes exactly what it added.

| Hook | Event | What it does |
| --- | --- | --- |
| `guard.mjs` | PreToolUse, `Bash\|PowerShell` | Blocks one-way doors: force push or delete of `main`, `master` or the `origin/HEAD` branch; a recursive delete of a drive root, a system folder, the home folder or a protected home folder (`.ssh`, `.aws`, `.config`, `.claude`, `.workflow-tools`, `Documents` and more), also as `/*` or `C:\*`; `prisma migrate deploy/dev/reset/resolve` and `prisma db push/execute/seed` when a database URL (from the command, the environment or the `.env` file in the cwd) is not local, or when the URL is hidden (a sourced file, `dotenv`, `--schema`, `pnpm --filter`, `wsl`, `ssh`); `vercel` production deploys, promotes and rollbacks; `npm`, `pnpm`, `yarn` and `bun publish` and `npm unpublish` without `--dry-run`. The line `prisma-migrations` in `~/.workflow-tools/guard-allow` allows `migrate deploy`, `migrate resolve` and `db execute --file prisma/migrations/<name>/migration.sql` on this machine. |
| `command-check.mjs` | PreToolUse, `Bash` | Sends a command back when it breaks a rule that agents often miss, and names the command to run instead: a test, lint, typecheck or build without [quiet-run](../quiet-run/README.md), a check piped into `tail`, `head`, `grep` or another filter (the pipe replaces the exit code, so a red run looks green), `git add -A`, `git add .` or `git commit -a` (other sessions may work in the same tree), and a commit subject over 50 characters. It follows `Q="node .../quiet-run.mjs"` and shell functions. It leaves checks inside `ssh`, `wsl` and `docker` alone, and merge, revert and fixup subjects. |
| `stop-check.mjs` | Stop | When Claude changed a code file in a git work tree (outside temp folders) with Edit, Write, MultiEdit or NotebookEdit since the last user message, and no check passed after the last change, it sends Claude back with the fix: run the tests, lint or one typecheck through quiet-run. It sends Claude back at most 3 times per user message, then lets the turn end with a note. Its own feedback does not count as a new user message, so it cannot loop. |

The deny list (production deploys, promotes and rollbacks, GitHub secrets, visibility and repo delete, `git push --mirror`, `git stash clear`, reads of private SSH keys, cloud credentials and `.env.production` in any folder) is in `lib/claude-settings.mjs`. Publishes are in the guard, because a deny rule cannot allow `--dry-run`.

## Behavior

- Exit 2 blocks and the message tells Claude the safer command. Any error in a hook exits 0: a broken hook never blocks a session.
- The guard is a seatbelt, not a sandbox. It does not see `find -delete`, `git clean -fdx`, `robocopy /MIR`, Python `shutil.rmtree`, `eval`, a command piped into `bash`, or a command in a script file. Deny rules do not see inside `bash -c '...'`, `wsl ... bash -lc` or `ssh host '...'`. The guard does, so production deploys are in both.
- "Messages to people" (email, chat, comments) have no rule: the commands are too many to list.
- The guard reads heredoc bodies only when a shell reads them (`bash <<EOF`), so text written to a file is data. A `git switch` or `git checkout <branch>` earlier in the same command changes the branch that a later push checks. A push target that is a variable or `$(...)` counts as the current branch unless the variable is set in the same command.
- The Stop hook sees only edits made with the edit tools of the main session. Edits made through a shell command or a subagent do not count. It reads only the last 16 MB of the transcript.
- A check is a passing command whose program is a test, lint, typecheck or build tool: a package script such as `pnpm --filter web test`, `vitest`, `pytest`, `tsc`, `node --test`, `node --check`, `quiet-run.mjs`, a `check`, `test`, `lint` or `gate` script, also inside `ssh`, `wsl`, `docker run`, `docker compose run/exec` and `bash -c`. A check word in an argument (`grep eslint`, a commit message) does not count. `--version` and `--help` do not count. A check followed by `|| true`, `|| :` or `|| exit 0` does not count. The hook cannot see the exit code of a check piped into `tail` or `grep`.
- When no check applies, Claude writes a line `No check: <reason>` in its final message.
- Codex, OpenCode, Vibe and Antigravity do not read these hooks.

## Sandbox

These hooks do not replace the Claude Code sandbox. Turn the sandbox on where it does not stop your normal work.

## Turn it off or undo it

- One session: start it with `AGENT_GUARDS_OFF=1` in the environment. Both hooks then exit 0 at once.
- There is no switch file: Claude could create it itself. A blocked command that you want: run it yourself in a terminal.
- One machine: run `node install.mjs --apply --no-hooks`. It removes only the entries that it added. Entries that were there before stay.

## Tests

```bash
node --test tools/claude-hooks/*.test.mjs
```
