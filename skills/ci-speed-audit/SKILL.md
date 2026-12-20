---
name: ci-speed-audit
description: Audit the CI, local gate and test suite of one repo and make them faster without checking less. Measures first, applies proven techniques, prunes rotten tests with proof, and records numbers for the next run. Use when asked to speed up CI, a gate, a build or tests, to audit test rot, or for the recurring CI audit.
---

# CI speed audit

Goal: the gate of this repo gets much faster and checks at least as much as before. Do the work, not only a report.

Read [PLAYBOOK.md](PLAYBOOK.md) in full before the first measurement. It holds the techniques that worked in real repos, the ideas that failed, and the rules for test removal.

## Scope

Audit the repo you are in, or the repo that the user names. One repo per run. If the user names several, take them one after the other.

## Steps

1. **Read the last run.** Open `docs/ci-speed.md` in the repo if it exists. It holds the last baseline, what changed, and what was rejected. Compare against it first: what got slower since then?
2. **Find the gate.** Read `AGENTS.md`, the workflow files and the gate scripts. The gate that runs locally is the one that counts.
3. **Measure** as in PLAYBOOK section 1, on the current default branch. Run on the host that the repo's `AGENTS.md` names, or on a host that no one else uses at that time. Cap memory for test runs, for example `NODE_OPTIONS=--max-old-space-size=4096`.
4. **Rank** the candidates by expected seconds saved for each gate run. Take them from the measurement, then from PLAYBOOK sections 2 and 5. Check section 3 before you try an idea.
5. **Apply** them one at a time: one branch and one PR for each, with before and after numbers from interleaved runs on the same host. Prove that a new tool or filter still catches an error that you put in on purpose. Drop a change with no clear gain.
6. **Prune tests** as in PLAYBOOK section 4. Each removal needs its proof and a written reason. A test that never runs, or that stays green while its code throws, is a finding: fix it or remove it with proof.
7. **Merge** under the rules of the repo. Do not deploy.
8. **Record** the run in `docs/ci-speed.md`, in its own PR or in the last one:
   - date, commit, host
   - seconds for each phase, before and after
   - merged changes with their PR links
   - rejected ideas with the measured reason
   - open items
9. **Feed back.** If you proved a technique or a failure that PLAYBOOK does not have, tell the user, with the numbers, so it can go into the playbook.

## Limits

- Never check less to save time: no skipped checks, no wider timeouts, no blanket retries, no test selection in a deploy gate.
- Never remove or weaken a failing test to get green.
- A gate that fails at random is worse than a slower gate. Run the new gate several times under normal host load before you keep a change to parallelism.
- Ask before a product decision, a paid service or a deploy.

## Report

Open with the gate time before and after. Then list what you merged, which tests you removed and why, what you rejected, and what you did not verify.
