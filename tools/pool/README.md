# Build pool

Test a proposed Git merge on this computer or a trusted SSH worker. Schedule checks for a branch and optionally merge reviewed commits at night. No hosted CI account is required.

## First check

Use Python 3.11 or later with psutil, Git with `merge-tree --write-tree`, Node.js and a Git identity. Install the build tools on each worker. Start in tools/pool.

```sh
python -m pip install psutil
cp example.json ~/pool.json
```

Set the repository URL, target branch and commands in your private copy. Use an absolute config path on Windows. Commands run in order at the root of a fresh checkout. Include dependency installation if needed. Use a URL without credentials and configure access separately.

```sh
python pool.py --config ~/pool.json status
python pool.py --config ~/pool.json run feature/search
```

Push the feature branch first. The coordinator fetches both tips, computes a merge commit and runs [test-guard](../test-guard/README.md). A worker must reproduce the same commit, pass every command and leave tracked files unchanged. The coordinator checks both tips again. A failure returns a nonzero exit code. The run command never pushes.

**Only run trusted branches and trusted configuration.** A checkout is not a sandbox. Build scripts have the worker account's access. Use a dedicated account without production credentials. Give remote workers read access only. Do not feed fork submissions into this queue.

## Terminal

Run `python pool.py --config ~/pool.json dashboard` for one report. Add `--watch` to refresh it every five seconds. Press Ctrl+C to exit. Redirecting output always prints one plain text report.

```text
Workers
  local         Ready         12% CPU   8.5 GiB RAM free   42.0 GiB disk free

Checks
  Passed         3.2s  fix/checkout  b923e307  local
  Failed         1.6s  fix/checkout  c23ad541  local

Queue
  feature/discount  18cac9c1
```

The report shows the last 100 checks for this repository and base. Each row identifies the branch tip. Time includes checkout and tests. The live view fits the window. Run a single report to see all rows. Test output stays in the terminal that ran the job. The next run marks interrupted checks.

## Add computers

Put this checkout at `workspace/workflow-tools` under the SSH account's home. Verify the SSH host key and configure unattended key login. Add an SSH alias to hosts, for example `["local", "builder"]`. The coordinator calls python3 on the worker. Use POOL_REMOTE_PYTHON and POOL_REMOTE_SCRIPT for other paths without spaces. Use the same tool revision and compatible Git versions on all computers.

The pool skips busy or unreachable machines and selects the eligible one with the most available RAM. It runs one job per worker account. A failed job stays failed until a retry. [Resource limits](RESOURCES.md) apply per command. Use foreground programs. A network timeout can leave a remote process running until its own limit.

## CI and nightly merges

Run `ci feature/search` from your scheduler. It checks the current branch against the latest base. It skips a successful pair until a tip or the configuration changes. Use `run` to force a fresh check.

```sh
python pool.py --config ~/pool.json queue feature/search
python pool.py --config ~/pool.json night
python pool.py --config ~/pool.json remove feature/search
```

Queue records the current feature commit under ~/.workflow-tools/pool on the coordinator. A later push needs a fresh review and queue command. Night processes entries in order. It runs fresh checks even after successful CI. With no flags it keeps passing entries for later. Conflicts and failures stay queued. An already merged commit leaves the queue.

To enable writes, set allow_merge to true and schedule `night --merge` on one coordinator. It only starts and pushes between 01:00 and 09:00 local time. Each successful job pushes the tested merge commit directly to the base branch with a normal Git push. Each subsequent job uses the new base. Branch protections still apply. The pool does not check pull request reviews or draft status. Keep writes disabled where merges require a pull request.

Example crontab entries after you replace the paths and branch. Use Task Scheduler on Windows. No schedule is installed automatically.

```cron
*/15 * * * * /opt/venv/bin/python /opt/workflow-tools/tools/pool/pool.py --config /etc/pool.json ci feature/search
5 1 * * * /opt/venv/bin/python /opt/workflow-tools/tools/pool/pool.py --config /etc/pool.json night --merge
```

To stop, disable the schedule and set allow_merge to false before the next run. For an incorrect merge, review a revert of the merge commit with the first parent as mainline.
