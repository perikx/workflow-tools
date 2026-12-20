import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addedSkips, checkRange, findViolations, isGuarded, parseNumstat, reasons, report } from "./test-guard.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "test-guard-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
const write = (file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
git("init", "-q", "-b", "main");
write("src/a.js", "export const a = 1;\n");
write("src/a.test.js", "test one\ntest two\n");
write("tests/helper.py", "x = 1\n");
write("vitest.config.ts", "export default { coverage: 90 };\n");
git("add", "-A");
git("commit", "-qm", "init");

function branch(name, change, message = "change") {
  git("checkout", "-q", "-B", name, "main");
  change();
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", message);
  return checkRange({ base: "main", head: name, repo: dir });
}

test("guarded paths", () => {
  for (const f of ["src/a.test.ts", "e2e/login.spec.ts", "tests/x.py", "pkg/test_x.py", "x_test.go", "__tests__/a.js", "tools/x.test.ps1", "vitest.config.mts", ".github/workflows/ci.yml", "scripts/ci-local.sh", "eslint.config.js", "conftest.py", "tools/Sync.Tests.ps1"]) {
    assert.equal(isGuarded(f), true, f);
  }
  for (const f of ["src/a.ts", "package.json", "tsconfig.json", "README.md", "src/testing-utils.ts", "docs/latest.md", "e2e/README.md", "src/__snapshots__/a.test.tsx.snap", "tests/fixtures/data.json"]) {
    assert.equal(isGuarded(f), false, f);
  }
});

test("numstat with renames and binaries", () => {
  const parsed = parseNumstat("1\t2\tsrc/a.js\0" + "0\t0\t\0old.test.js\0new.js\0" + "-\t-\timg.png\0");
  assert.deepEqual(parsed, [
    { added: 1, deleted: 2, from: "src/a.js", file: "src/a.js" },
    { added: 0, deleted: 0, from: "old.test.js", file: "new.js" },
    { added: null, deleted: null, from: "img.png", file: "img.png" },
  ]);
});

test("skip markers", () => {
  for (const line of ["+  it.skip('x', () => {})", "+test.only('x')", "+  xit('x')", "+@pytest.mark.skip(reason='x')", "+    t.Skip(\"flaky\")", "+#[ignore]", "+  Describe 'x' -Skip {", "+    continue-on-error: true", "+  run: pnpm test || true"]) {
    assert.equal(addedSkips(line), 1, line);
  }
  assert.equal(addedSkips("-  it.skip('x')\n+  it('x')\n+++ b/it.skip.js"), 0);
  for (const line of ["+const maybe = config.enabled ? describe : describe.skip;", "+(env.db ? describe : describe.skip)('db', () => {})", "+describe.skipIf(!env.db)('db', () => {})"]) {
    assert.equal(addedSkips(line), 0, line);
  }
});

test("a skip marker added to a gate file needs a reason", () => {
  const f = ".github/workflows/test.yml";
  const v = findViolations([{ file: f, from: f, added: 1, deleted: 0 }], () => "+    continue-on-error: true");
  assert.equal(v.length, 1);
  assert.match(v[0].why, /skip/);
  assert.deepEqual(findViolations([{ file: f, from: f, added: 1, deleted: 0 }], () => "+    timeout-minutes: 10"), []);
});

test("package.json check scripts count as gate lines", () => {
  const change = [{ added: 1, deleted: 1, from: "apps/web/package.json", file: "apps/web/package.json" }];
  const patch = (text) => () => text;
  assert.match(findViolations(change, patch('-    "test": "vitest run",\n+    "test": "echo ok",'))[0]?.why ?? "", /check script "test" removed or changed/);
  assert.match(findViolations(change, patch('-    "test:db": "vitest run db",'))[0]?.why ?? "", /"test:db"/);
  assert.deepEqual(findViolations(change, patch('-    "vitest": "^3.0.0",\n+    "vitest": "^3.1.0",')), []);
  assert.deepEqual(findViolations(change, patch('-    "build": "next build",\n+    "build": "next build --turbo",')), []);
});

test("new tests, added test lines, same-size edits and source changes pass", () => {
  assert.equal(branch("add-test", () => write("src/b.test.js", "new\n")).ok, true);
  assert.equal(branch("add-line", () => write("src/a.test.js", "test one\ntest two\ntest three\n")).ok, true);
  assert.equal(branch("edit", () => write("src/a.test.js", "test one\ntest 2\n")).ok, true);
  assert.equal(branch("helper", () => write("tests/helper.py", "x = 2\n")).ok, true);
  const src = branch("src", () => write("src/a.js", "export const a = 2;\n"));
  assert.equal(src.ok, true);
  assert.equal(report(src), "");
});

test("shrunk, deleted, moved or skipped tests and changed gates need a reason", () => {
  for (const [name, change, why] of [
    ["weaken", () => write("src/a.test.js", "test one\n"), /1 line removed/],
    ["shrink", () => write("src/a.test.js", "test one and two\n"), /1 line fewer/],
    ["delete", () => unlinkSync(path.join(dir, "src/a.test.js")), /2 lines removed/],
    ["move", () => renameSync(path.join(dir, "src/a.test.js"), path.join(dir, "src/a.disabled.js")), /moved to src\/a\.disabled\.js/],
    ["skip", () => write("src/a.test.js", "test one\nit.skip('two')\n"), /adds 1 skip/],
    ["gate", () => write("vitest.config.ts", "export default { coverage: 10 };\n"), /gate file: 1 line removed or changed/],
  ]) {
    const result = branch(name, change);
    assert.equal(result.ok, false, name);
    assert.match(report(result), why, name);
    assert.match(report(result), /Test-Change: <reason>/, name);
  }
});

test("a Test-Change trailer in any commit of the branch passes and is reported", () => {
  git("checkout", "-q", "-B", "fixed", "main");
  write("src/a.test.js", "test one\n");
  git("add", "-A");
  git("commit", "-qm", "test: drop duplicate");
  git("commit", "-q", "--allow-empty", "-m", "test: explain", "-m", "Test-Change: test two duplicated test one");
  const result = checkRange({ base: "main", head: "fixed", repo: dir });
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, ["test two duplicated test one"]);
  assert.match(report(result), /Reason given: test two duplicated test one/);
  assert.equal(branch("empty-reason", () => write("src/a.test.js", "x\n"), "test: x\n\nTest-Change:").ok, false);
  assert.equal(branch("placeholder", () => write("src/a.test.js", "x\n"), "test: x\n\nTest-Change: <reason>").ok, false);
});

test("the base is the merge base, so changes on main do not count", () => {
  git("checkout", "-q", "-B", "feature", "main");
  write("src/c.js", "c\n");
  git("add", "-A");
  git("commit", "-qm", "feature");
  git("checkout", "-q", "main");
  write("src/a.test.js", "changed on main\n");
  git("commit", "-qam", "main moves");
  assert.equal(checkRange({ base: "main", head: "feature", repo: dir }).ok, true);
});

test("cli exits 1 with the fix and 0 without violations", () => {
  const script = fileURLToPath(new URL("./test-guard.mjs", import.meta.url));
  branch("cli-bad", () => unlinkSync(path.join(dir, "tests/helper.py")));
  const bad = spawnSync(process.execPath, [script, "--repo", dir, "--base", "main", "--head", "cli-bad"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /tests\/helper\.py: 1 line removed/);
  const good = spawnSync(process.execPath, [script, "--repo", dir, "--base", "main", "--head", "src"], { encoding: "utf8" });
  assert.equal(good.status, 0, good.stderr);
});

test("only a trailer block counts as a reason", () => {
  assert.deepEqual(reasons("test: x\n\nTest-Change: the v1 API is gone\0"), ["the v1 API is gone"]);
  assert.deepEqual(reasons("test: x\n\nBody.\n\nRefs: #4\nTest-Change: split the slow suite\0"), ["split the slow suite"]);
  assert.deepEqual(reasons("subject\n\nTest-Change: quoted\nmore prose\0"), []);
  assert.deepEqual(reasons("Test-Change: subject only\0"), []);
  assert.deepEqual(reasons("test: x\n\nTest-Change: <reason>\0"), []);
});
