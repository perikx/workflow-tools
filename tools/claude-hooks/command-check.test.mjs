import assert from "node:assert/strict";
import { test } from "node:test";
import { checkProblem, split, stageProblem, subjectProblem } from "./command-check.mjs";

const Q = "node /x/tools/quiet-run/quiet-run.mjs --label t --";
const none = () => [];

test("sends plain and piped checks to quiet-run", () => {
  for (const c of [
    "pnpm typecheck",
    "pnpm vitest run lib/a.test.ts | tail -5",
    "pnpm oxlint a.ts",
    "pnpm exec vitest run lib/a.test.ts 2>&1 | tail -20",
    "cd /repo && flock /tmp/x.lock timeout 100 nice -n 15 pnpm exec vitest run lib",
    "(pnpm exec oxlint a.ts)",
    "git status; pnpm exec oxlint $(git diff --name-only | grep ts$) | tail -3",
    `${Q} pnpm typecheck | tail -5`,
  ]) assert.ok(checkProblem(c), c);
});
test("lets good commands and plain text through", () => {
  for (const c of [
    `${Q} pnpm exec vitest run lib`,
    `cd /repo && ${Q} pnpm typecheck; git status | head`,
    "grep -rn vitest package.json | head",
    "git commit -m 'test(x): run pnpm typecheck | tail'",
    "cat > a.md <<'E'\npnpm typecheck | tail\nE",
    "pnpm exec vitest --version | head -1",
    'surface-lauf "pnpm typecheck"',
    "ssh host 'pnpm test' | tail",
    "pnpm dev",
  ]) assert.equal(checkProblem(c), null, c);
});
test("names a command that works", () => {
  assert.match(checkProblem("A=1 pnpm exec oxlint $(git ls-files | grep ts$) 2>&1 | tail -3"), /\n {2}A=1 node \S+quiet-run\.mjs --label lint -- pnpm exec oxlint \$\(git ls-files \| grep ts\$\)\n/);
  assert.match(checkProblem(`${Q} pnpm typecheck | tail -5`), /\n {2}node \/x\/tools\/quiet-run\/quiet-run\.mjs --label t -- pnpm typecheck\n/);
});
test("stops staging of the whole tree", () => {
  for (const c of ["git add -A", "git add . && git commit -m x", "cd a && git add --all", "git commit -am 'fix: x'", "git -C /r add -u"]) assert.ok(stageProblem(c, "/", none), c);
  for (const c of ["git add lib/a.ts", "git add -A -- lib/a.ts", "git commit -m 'a: b'", "GIT_INDEX_FILE=/tmp/i git add -A", "git commit --amend --no-edit", "git commit -q -F - <<'E'\na: b\nE"]) assert.equal(stageProblem(c, "/", none), null, c);
  assert.match(stageProblem("git add -A", "/", () => [" M a.ts", "?? b.ts"]), / M a\.ts\n {2}\?\? b\.ts/);
});
test("checks the commit subject", () => {
  const long = "fix(aufgaben): flatten the answer bar on low windows";
  for (const c of [`git commit -m "${long}"`, `git commit -qm '${long}'`, `git add a && git commit -q -F - <<'E'\n${long}\n\nBody\nE`]) assert.ok(subjectProblem(c), c);
  for (const c of ["git commit -m 'fix(a): short'", `git commit -m 'fix(a): short' -m '${long}'`, `git log --grep "${long}"`, 'git commit -m "$MSG and some more text that is long enough to count"', `git merge x -m 'Merge ${long}'`]) assert.equal(subjectProblem(c), null, c);
});
test("keeps substitutions in one part", () => {
  assert.deepEqual(split("a $(b | c; d) | e").map((p) => [p.text, p.sep]), [["a $(b | c; d)", "|"], ["e", ""]]);
  const lookup = "QR=$(sed -n 's/.*`node \\(.*quiet-run.mjs\\) .*/\\1/p' a.md | head -1)";
  assert.equal(split(`${lookup}; echo $QR`).length, 2);
  assert.ok(checkProblem(`${lookup}\nnode $QR --label a -- pnpm exec vitest run x; pnpm exec vitest run x | tail -3`));
});
test("follows variables and functions to quiet-run", () => {
  for (const c of [
    'Q="node /x/quiet-run.mjs"\n$Q --label t -- pnpm typecheck',
    "Q=/x/quiet-run.mjs; node $Q --label t -- pnpm exec vitest run",
    'q() { node /x/quiet-run.mjs --label "$1" -- "$@"; }\nq pnpm typecheck',
  ]) {
    assert.equal(checkProblem(c), null, c);
    assert.ok(checkProblem(`${c} | tail -3`), c);
  }
});
