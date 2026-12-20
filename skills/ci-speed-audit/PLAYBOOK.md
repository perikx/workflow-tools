# CI and test speed playbook

Reference for an agent that audits the CI, local gate and tests of one repo. It collects what made real gates faster and what failed. The gains come from measured runs in TypeScript, Python and Docker projects. Your numbers will differ: measure them again.

Rules that come first (also see Ramp, https://glass.ramp.com/news/how-we-made-our-ci-3x-faster):

- Never check less. The full suite runs on the merged result before anything reaches the default branch.
- No blanket retries, no wider timeouts, no skipped tests to get green. A check that needs a retry has a bug.
- One change at a time, with before and after numbers from real runs on the same host.

## 1. Measure first

1. Find the gate that counts. Read `AGENTS.md`, the CI workflow files and the gate scripts (`ci:local`, `gate.sh`, `scripts/ci-*`).
2. Time each phase of the gate: setup (clone, install, codegen, images), static checks (lint, format, typecheck), tests, build, E2E. Print one line per phase, for example `lint pass 2 s ... tests pass 228 s`. If the gate has no per-phase output, add it first.
3. Split the test time:
   - Vitest prints `Duration ... (tests 52%, import 25%, environment 21%)` and, from 5.x, the worker startup time. Use `--reporter=json --outputFile.json=r.json` for the duration of each file and test.
   - Import cost per module: `test.experimental.importDurations: { print: true, limit: 30 }` in a merged config.
   - CPU profile of one file: `vitest run <file> --pool=forks --maxWorkers=1` with `NODE_OPTIONS="--cpu-prof --cpu-prof-dir=<dir>"`. Compare CPU time to wall time: a file that is idle most of its run waits on timers.
   - pytest: `--durations=30`, and the sum of the setup time across xdist workers.
   - Playwright: the wall time of each spec from a run with 1 worker, and the `beforeAll` time of each shard.
4. Host load makes timings wrong. In one measured case, the slowest file took 88.7 s in a recorded timing file and 10.7 s alone, and the same suite took 225 s to 356 s on the same commit.
   - Record the CPU load before each run.
   - Compare variants interleaved (A, B, A, B), never A twice and then B twice.
   - Do not compare hosts. The same suite took 900 s on a 4-core laptop and 230 s on a desktop.
5. CI history: step times (p50 and p95) from the API of your CI, and the causes of red runs. In one project, 21 of 34 red runs were typecheck heap failures.
6. Set a budget for each phase, then check it in code. Ramp's targets: lint and format under 1 s, typecheck under 5 s, a test shard under 30 s, local pre-push checks under 9 s.

## 2. Techniques that worked

Format: symptom; detect; fix; gain; pitfall.

**Duplicate CI runs.** Each PR commit ran for `push` and for `pull_request`. Detect: count the runs for each SHA. Fix: `push` only on the default branch; a concurrency group per PR number that cancels older PR runs. Gain: 238 of 655 runs were duplicates.

**Slow typecheck.** Detect: time `tsc --noEmit`, look for heap failures. Fix: a native TypeScript checker. Verify the new checker with errors that you put in on purpose, across `.ts`, `.tsx`, `.mts`, path aliases, tests and routes. Gain: 88 s p50 in CI to 10 s; in a smaller project 5 s to 0.2 s. Pitfall: the lib sets can differ, and the new checker can reject newer APIs.

**Slow linter.** Fix: oxlint, with the config migrated. Turn every rule that already passes into an error. List what the old linter found that the new one misses. Gain: ESLint 84 s p50 to 3 s.

**Static checks in series.** Fix: run lint, typecheck and other static checks in parallel, and start the tests only when they pass. Gain: a type error put in on purpose stops the gate after 4 s instead of after the suite.

**Checks that scan every file.** Fix: skip files that cannot match (a comment check skips files without `//` or `/*`). Add a `--changed` mode that falls back to all files when the base is missing or the checker changed. Gain: 9.8 s to 2.0 s. Pitfall: a sparse checkout made the check skip code in excluded folders. The check must fail and name the file.

**Setup takes most of the time.** Detect: setup p50 and p95 for each step. Fix: cache `node_modules` and generated clients, keyed by the lockfile and the schema; cache Playwright browsers; blobless clone (`filter: blob:none`); a sparse checkout without asset folders for lint and typecheck jobs; seed caches from a default-branch job (one PR cannot read the cache of another PR). Gain: sparse checkout 104 s and 720 MB to 19 s and 73 MB.

**Codegen on every run.** Fix: hash the inputs (lockfile, schema, generator), store a stamp, and generate again only on a change or a missing output. Check the browser by its executable path; do not start it.

**Wrong worker count.** Fix: one worker per physical core, not per logical thread. Gain: fewer timeouts under load on a 4-core host.

**Runner upgrade.** Fix: Vitest 4.1 to 5.1. Gain: full suite 484 s to 366 s, with the same test counts. Pitfall: the mutation tool (Stryker 9.6) reported every mutant as survived under the new runner, until it was updated too.

**Shards split by file count.** Fix: give the files to the shards longest first, each to the lightest shard, from recorded seconds per file. Unit test the sequencer. Gain: three E2E shards of 966, 962 and 951 s. Pitfall: weights recorded on a loaded host are wrong (see 1.4). Refresh them from a calm run.

**Tests selected by changed files.** Fix: on PRs only, `vitest --changed=origin/<base>`. Force a full run when the lockfile, a config, the schema or data read through `fs` changes (`forceRerunTriggers`). Run the full suite in the merge queue and on the default branch. Prove the filter with a hidden change: a typo in a JSON data file selected 0 test files until the data folder was a trigger. Pitfall: the module graph does not see JSON or `fs` reads. Never use selection in a deploy gate.

**Pre-push hook.** Fix: lint the changed files and typecheck before a push, as a hook, because agents skip steps. Gain: 2 to 6 s, and it blocks errors put in on purpose. Pitfall: the Windows command line limit (32 KB). Split long file lists with `xargs -s`.

**Slow test files that compute too much.** Detect: run with `--testTimeout=700` to list the slow tests. Fix: generate seeded data once per file and freeze it; move brute-force searches out of loops; reuse buffers. Gain: 12 tests over 700 ms to 0, with the same checks and no larger timeout.

**Real-time waits in tests.** Fix: fake timers, and assert both sides of the boundary (open at `TIMEOUT_MS - 1`, closed at the deadline). Stub `AbortSignal.timeout` and assert the value it gets. In E2E tests, move the dates of database rows back instead of sleeping. Gain: a unit suite 11.5 s to 3 s; two E2E tests stopped waiting 3 real minutes each.

**Fixed pauses in the product.** Fix: wait for the event (a socket message, a finished download) with the old pause as the upper limit. Make pauses constants that only the test harness lowers. Gain: 57 to 65 s per case to 23 to 26 s.

**Expensive fixtures.** Fix: the cheapest password-hash parameters in tests, plus one test that pins the production parameters and signs in once with them; run migrations in the process instead of in 12 subprocesses. Gain: pytest 182 s to 137 s.

**A database for each test or tenant.** Fix: install once into a template database, clone it with `CREATE DATABASE ... TEMPLATE`, and key the template by image, date and module tree. Keep one real install test. Gain: 38.3 s to 6.1 s for each tenant; shard `beforeAll` 1223 s to 387 s.

**Container restarts and health checks.** Fix: reset in-memory state with a signal that only tests can send (behind a flag and a test domain) instead of 16 restarts. Postgres `start_interval: 1s` during `start_period`. Gain: up to 5 s for each `compose up`.

**Docker layers built again on every code change.** Fix: put heavy apt, browser and desktop layers below `COPY src`; key the browser layer by the Playwright version, not by the whole lockfile; cache mounts for package managers; a prebuilt gate runner image keyed by its inputs and the week number. Gain: gate start to first step 1006 s to 21 s warm; images after a source change 223 s to 18 s. Pitfall: without the week key, the browser never updates.

**Serial E2E cases.** Fix: N compose projects side by side, each with its own database and one network; cases split by measured time; a shard without a result is red; print the container logs of a failed shard. Gain: 17 minutes to 4 minutes. Pitfall: Docker ran out of address pools with 3 networks per shard.

**Gates collide on one host.** Fix: a lock (for example a named container) so that a second gate waits. Take the lock before the image build.

**Browser tests compile assets each time.** Fix: one shared stage per run, the Vite cache in `node_modules`, precompiled CSS behind a lock file, no file watcher, `domcontentloaded` instead of `networkidle`. Gain: 16.1 s to 13.7 s for 7 files.

**The build repeats the typecheck.** Fix: turn off the typecheck of the build (for Next.js, `typescript.ignoreBuildErrors` behind an environment variable) when the gate already typechecks. Gain: 1035 s to 905 s.

**Pauses inside test helpers.** `@testing-library/user-event` with `userEvent.setup()` waits for a real `setTimeout` after every action (`delay: 0` is still a timer). Fix: `userEvent.setup({ delay: null })`, and a guard test that fails on a bare `setup()` and names the fix. Keep `{ delay: 0 }` where a test reads state between two actions. Gain: 97 component test files, 417 s to 304 s file time. Pitfall: the error message of the guard contained `userEvent.setup()` and matched itself.

**Assertion overhead in data tests.** Detect: count `expect.getState().assertionCalls` per file in a setup file, and profile it. One data test file made 865000 `expect` calls, and chai and the state of Vitest took more than half of its CPU time. Fix: an `expect` wrapper that checks `toBe`, `toEqual` (`util.isDeepStrictEqual`), `toBeNull`, number compares and `toHaveLength` directly, and calls the Vitest matcher only when that check fails, so the failure message stays the same. Prove it with a test that compares the pass and failure messages with Vitest for each fast matcher. Gain: 114 files, 183 s to 109 s wall time. Pitfall: bind other matchers with `Reflect.apply`. `Function.prototype.bind` reads `length` and `name` on the proxied methods of chai and throws.

**Barrel imports in tests.** Detect: time `await import(x)` inside a test. A date-picker locale barrel loaded every locale (2.1 s, the picker itself 0.1 s) and made a `beforeAll` hit its 10 s limit under load. Fix: import the single module and forbid the barrel with `no-restricted-imports` and a message that names the fix.

**Database tests that never run.** Run them in one container that holds Postgres and the test runner: build the schema once into a template database, `CREATE DATABASE ... TEMPLATE` for each name the tests expect, run the groups in parallel, and keep `node_modules` in a named volume keyed by the lockfile. Pitfall: start the container with `--init`. Without it, Postgres is PID 1 and adopts orphaned worker processes. When a test kills such a process, Postgres treats it as a crashed backend and restarts all connections ("the database system is in recovery mode"). Detect: search the tests for `skipIf(!process.env` or `describe.runIf`, and check which variables the gate sets. Gain: 451 tests that never ran now run, with no clear cost in gate wall time.

**The gate competes with interactive work.** Detect: people or agents report lag while gates run; gates time out. Fix: the gate starts itself again under `nice -n 1`. In Git Bash on Windows that is the priority class "BelowNormal" (`nice -n 2` and more is "Idle", too low), and child processes inherit it. Allow one gate per host with a `mkdir` lock that takes over the lock of a dead PID (Git Bash has no `flock`).

**E2E dev server on webpack.** `next dev --webpack` compiles each route on its first visit and can hold 6 to 9 GB. If webpack is only there for a `resolve.alias`, set the same alias in `turbopack.resolveAlias` and drop `--webpack`. Prove the alias with a run without it (that run must fail). Gain: 445 s to 284 s, peak memory 9.0 GB to 6.1 GB.

**Symlink tests on Windows.** `symlinkSync(target, path, "dir")` throws EPERM without admin rights or Developer Mode. Use `"junction"`: it needs no rights, `lstat().isSymbolicLink()` is true for it, and other platforms ignore the type.

## 3. Measured and rejected

| Idea | Result | Try again when |
|---|---|---|
| A headless browser without layout for widget and E2E tests | Not tried: it skips CSS layout and painting, and the tests measure boxes, overlaps and screenshots | Tests that only read the DOM and the network |
| 20 Vitest workers instead of 10 on 20 threads | 22 % faster, 3 of 4 runs red on 5 s timeouts under load; 10 workers 4 of 4 green | The timeout-prone tests are fixed |
| Vitest `isolate: false` for the whole suite | 178 failures in 38 files (mocks leak); Ramp saw 650 failures | Only for a project of pure data tests |
| Vitest `vmForks` pool | No gain, 12 failures | Only with a new reason |
| `--maxWorkers=1` to stop timeouts | CI Vitest took 17.5 minutes | Never; fix the slow tests |
| A larger test timeout | Hides growth | Only with a written reason and a measured runtime |
| pytest workers capped at `min(cores, 8)` | 16.5 % slower on a many-core host | Never on many-core hosts |
| One Playwright browser per pytest worker | An open `sync_playwright()` breaks a later `asyncio.run()` | The product stops starting Playwright itself |
| Shorter sleeps in timing tests | 0.3 s tolerance, unstable under load | The code takes an injectable clock |
| Unit tests and testbed in parallel in one gate | Flaky under load | The gate host is dedicated |
| Changed-file test selection in a deploy gate | Can miss data and `fs` changes | Never |
| A newer jsdom (Ramp) | 20 % faster for Ramp, 68 failures (controls that show only on hover were hidden) | Not tried |
| `chai.config.useProxy = false` | No clear gain on a file with 865000 assertions | Never; use the fast `expect` wrapper in section 2 |

## 4. Test pruning and test rot

Never remove or weaken a failing test to make a change pass. Each removal needs a written reason in the commit body. Ramp deleted tests that passed only because the old runner was slow, and fixed the tests that checked something.

Signals and how to find them:

- **Tests that test nothing.** Search the log of a green run for caught errors. In one suite, a route test logged `TypeError: Cannot read properties of undefined (reading 'create')` 59 times from an incomplete database mock, and stayed green. Command: `vitest run 2>&1 | grep -E 'TypeError|failed' | sort | uniq -c | sort -rn`.
- **Tests that never run.** Suites that skip without an environment variable. Compare the skipped count to the total. Wire them into a nightly run or the gate, or delete them with a reason.
- **Real timers.** `git grep -nE 'setTimeout|sleep\(|waitForTimeout|time\.sleep'` in the tests; the idle CPU share from a profile.
- **Order leaks.** Random order with a recorded seed (for pytest, `pytest-randomly` with the run id as seed). One suite found a background thread that a test left running and that broke a later test. Its `conftest.py` now fails a test that leaks such a thread.
- **Load flakes.** A test that fails only under load and passes alone has a timing bug or computes too much. Profile it. Do not run it again until it is green.
- **Timeout bumps.** `git log -S'testTimeout' -S', 60000)'` shows tests that grew. Each bump is a candidate for "Slow test files that compute too much".
- **Dead code tests.** A test whose only import target has no other importer outside the tests. Check the import graph before you act.
- **Cost far above value.** The seconds of each test from the JSON report against what it protects. One single test took 60 to 100 s and set the floor of the whole run.
- **Time bombs.** A result that depends on the wall clock. One test failed only after 22:00 local time. Another created a job at a fixed date, and three months later the waiting time overflowed an integer column, which was a product bug. Run suspect suites late in the evening and with the clock moved a month ahead.
- **Test databases built differently from production.** Tests that set up their database with `prisma db push` lack the SQL functions and triggers from migrations, and fail when product code calls one. Build test databases with the same schema tool as production.
- **Row level security without a policy.** A role with table grants on a table that has RLS on and no policy for that role sees zero rows and gets no error. Only a test that runs as the real minimal role finds it. Run worker database tests as the production role, not as a superuser.
- **Fixture copies under load.** A test that copied an 11 MB fixture tree into the temporary folder took 0.5 to 1 s alone and went over its 5 s limit at 10 workers. Copy less or share one read-only copy. Do not raise the timeout.

Evidence before a removal:

1. The test passes or fails for the reason it claims (read it, run it).
2. Mutation proof: break the implementation on purpose (or run a mutation tool) and show that another remaining test fails. If no other test fails, the test is not redundant.
3. Verify the mutation tool first: one version called every mutant survived.
4. The same test count and the same failures before and after, except the removed tests.
5. The commit body names the test, the reason and the proof.
