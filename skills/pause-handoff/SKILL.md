---
name: pause-handoff
description: Write a compact, anchored handoff before pausing for human input, hitting a one-way door, switching sessions or compacting a long context. Keeps user directives, confirmed effects, rejected approaches, unverified work and resume pointers separate so a fresh session hours later resumes accurately without repeating dead ends. Use whenever pausing for user approval or handing off long-running work.
---

# Pause Handoff

Use this skill whenever you pause a long-running task to wait for user input, hit a one-way door, or hand work off to a fresh session. The goal is to let the user close or park this session and resume hours later in a fresh context without losing verified state or repeating failed ideas.

## Rules

1. Separate confirmed facts from proposals. Never list an untested edit, an unrun command or a guess under Confirmed effects.
2. Keep the original user goal and constraints untouched. Do not weaken or rewrite them to fit partial work.
3. Record every rejected approach with the exact failure or evidence that ruled it out, so the next session does not retry it.
4. Name the exact decision needed from the user. Offer concrete options and mark one recommended option.
5. Keep the handoff short and self-contained. Link files, commits and PRs instead of pasting long logs.

## Required sections

Write these six sections in your pause reply:

```markdown
## Pause Handoff: <short-slug>

### Goal and constraints
- Original request: <one or two sentences>
- Hard constraints: <rules, scope boundaries, one-way doors>

### Confirmed effects
- Repo and branch: `<path>` on `<branch>` (HEAD `<sha>`)
- Files changed: <paths and one-line summary each>
- Verified checks: <exact commands run and observed results>
- External state: <PR link, queued build, created worktree, or "none">

### Rejected approaches
- <approach tried>: <exact failure, error or reason it was ruled out>

### Unverified and open work
- <remaining steps and checks not yet run>

### Decision needed
- Question: <one specific product, taste or one-way-door question>
- Options:
  1. (Recommended) <option A and consequence>
  2. <option B and consequence>

### Resume pointers
- Next command or step after approval: <exact command or action>
- Recovery note: <anything to reconcile or clean up before continuing>
```

## Resuming from a handoff

When a fresh session resumes from a pause handoff:

1. Read the handoff and treat claims in it as hearsay until you check `git status -sb`, `git log -n 3 --oneline` and the referenced files.
2. Do not retry anything under **Rejected approaches** unless the user changed the constraint or new evidence invalidates the old failure.
3. Apply the user's answer to **Decision needed** and execute **Resume pointers**.
