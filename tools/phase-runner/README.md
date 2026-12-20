# phase-runner

Runs Build, Test, Fix and Pause for Human as separate, fresh agent sessions. Plain JavaScript controls the loop.

## Why it exists

When a smart coding agent calls a slow test agent and stays open waiting, the prompt cache of the parent session can expire while the tester works. `phase-runner` moves the waiting loop out of the LLM and into plain code (0 tokens, no cache timer):

1. **Build:** Runs a fresh builder session (for example, `agy` or `claude`), saves its short handoff, and exits completely.
2. **Test:** Runs a fresh tester session (for example, `codex`, `opencode`, or a custom command) with only the task, builder handoff, and git diff. Even if testing takes 30 minutes, no parent LLM is waiting.
3. **Fix (only on failure):** Runs a fresh small fixer session with only the handoff and the bounded failing test tail, then loops back to Test.
4. **Pause for human:** Writes `handoff-final.md`, saves `waiting-for-human` to `state.json`, and exits with zero open AI sessions.

## Use

```sh
# Dry run to inspect exact commands and generated prompts without calling models
node tools/phase-runner/phase-runner.mjs start \
  --repo C:\path\to\repo \
  --task "Add retry backoff to webhook sender" \
  --builder agy \
  --tester codex \
  --dry-run

# Real run with an optional deterministic test command check
node tools/phase-runner/phase-runner.mjs start \
  --repo C:\path\to\repo \
  --task "Add retry backoff to webhook sender" \
  --builder claude \
  --tester codex \
  --test-cmd "npm test"

# Inspect, resume after a crash, approve, or request changes hours later
node tools/phase-runner/phase-runner.mjs status <runId>
node tools/phase-runner/phase-runner.mjs resume <runId>
node tools/phase-runner/phase-runner.mjs approve <runId>
node tools/phase-runner/phase-runner.mjs revise <runId> --feedback "Also handle HTTP 429 Retry-After"
```

Runner specs accept `agy[:model[:effort]]`, `claude[:model]`, `codex[:model]`, `opencode[:provider/model]`, or `cmd:<shell command>`. State and full logs live under `workflow-tools/phase-runner` in the temporary folder of the system. Override it with `--state-dir` or `PHASE_RUNNER_STATE_DIR`.

A step passes only when the agent ends its output with `VERDICT: PASS`. No verdict counts as a failure.

## Permissions

The agents run without a person to approve their actions:

| Backend | Mode |
| --- | --- |
| `claude` | `--permission-mode bypassPermissions`: no prompts and no sandbox. |
| `codex` | `exec -s workspace-write`: the Codex sandbox, writes only in the repository. |
| `opencode` | `run --auto`. |
| `agy` | `--mode auto`. |
| `cmd` | Your command, run through the shell. |

Run phase-runner only on a repository and a machine where that is safe, for example in a separate worktree or a container.

## Test

```sh
node --test tools/phase-runner/phase-runner.test.mjs
```
