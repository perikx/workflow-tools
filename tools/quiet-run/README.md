# quiet-run

Wraps verbose test, build and lint commands, so that their output stays out of the context of the agent.

## What it does

- Runs any command and writes the full cleaned log to disk (`workflow-tools/quiet-run` in the temporary folder of the system, or `QUIET_RUN_LOG_DIR`).
- Strips ANSI escape codes and carriage returns.
- On pass (exit 0), prints one status line, up to 3 detected summary lines, and the full log path.
- On fail (non-zero exit), prints the exit code, detected error lines, the last `--tail` lines (default 60), capped at `--max-bytes` (default 12,000 bytes), plus the full log path. Preserves the exact exit code.
- With `--timeout <seconds>` (a positive number, fractions allowed), stops the command together with its child processes when it runs longer (process group `SIGTERM`, then `SIGKILL` after 2 s on Linux and macOS; `taskkill /T /F` on Windows). Prints `TIMEOUT <label> (after <seconds>s, ...)` with the error lines and tail of the output that arrived before the stop, and exits with code 124. Without `--timeout` there is no limit. On Linux and macOS the command then runs in its own process group, and `SIGINT`, `SIGTERM` and `SIGHUP` sent to quiet-run are forwarded to that group (with the same `SIGKILL` after 2 s), so the command does not outlive quiet-run; quiet-run then prints the usual `FAIL` summary.

## Use

```sh
node tools/quiet-run/quiet-run.mjs --label tests -- python -m unittest discover -s tests -t . -v
node tools/quiet-run/quiet-run.mjs --tail 40 -- npm test
node tools/quiet-run/quiet-run.mjs --timeout 600 --label e2e -- npm run e2e
node tools/quiet-run/quiet-run.mjs --shell --label lint -- "pnpm lint && pnpm typecheck"
```

## Test

```sh
node --test tools/quiet-run/quiet-run.test.mjs
```
