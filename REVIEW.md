# Review instructions

This is the default for every repo. A repo can have its own `REVIEW.md` at its root: copy this file there and fill in the first section. The repo file wins.

## What failure means here

Failure means a user loses work or data, a user sees data that is not theirs, a secret leaks, or a change reaches production without a green gate. A finding that can cause this is always Important.

A repo file replaces this section with the worst failures of that repo, and names the parts that broke before and what to check when they change.

## Findings

- A claim about behavior needs a file and a line as evidence.
- A finding needs a reproduction that the author can run: a failing test, a command with its output, or a screenshot. Without one it is a candidate: reproduce it or drop it.
- If a bug is part of a pattern, say so, so every case gets fixed.
- A change that removes, skips or weakens a test is Important unless the PR gives a written reason.
- Skip lockfiles, generated code, build output, and anything a lint, typecheck or test in the gate already checks.

## Severity

- Important: a bug the change adds or makes worse.
- Pre-existing: a bug that was there before the change. Report it, do not ask for a fix in this PR.
- Nit: style, naming, wording. Report five Nits at most. A Nit never blocks a merge.

## Rounds

- A review of the same PR again looks only at what changed since the last review.
- One review round, then one fix round. If the fixes need another round, stop and find the root cause instead.
