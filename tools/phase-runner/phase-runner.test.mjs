import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  approveRun,
  buildInvocation,
  createRun,
  detectVerdict,
  parseRunnerSpec,
  resumeRun,
  reviseRun,
  runPipeline,
} from "./phase-runner.mjs";

function makeTempGitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "phase-runner-test-"));
  const repo = join(dir, "repo");
  const stateDir = join(dir, "state");
  execFileSync("git", ["init", repo], { stdio: "ignore" });
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"], { stdio: "ignore" });
  execFileSync("git", ["-C", repo, "config", "user.name", "Test"], { stdio: "ignore" });
  writeFileSync(join(repo, "app.txt"), "initial\n", "utf8");
  execFileSync("git", ["-C", repo, "add", "app.txt"], { stdio: "ignore" });
  execFileSync("git", ["-C", repo, "commit", "-m", "init"], { stdio: "ignore" });
  return { dir, repo, stateDir };
}

function writeStubScript(dir, name, code) {
  const scriptPath = join(dir, name);
  writeFileSync(scriptPath, code, "utf8");
  return `cmd:"${process.execPath}" "${scriptPath}"`;
}

test("parseRunnerSpec and buildInvocation cover all supported CLI backends", () => {
  const agy = parseRunnerSpec("agy:gemini-4-neon:high");
  assert.deepEqual(buildInvocation(agy, { repo: "/r", promptFile: "/p.md" }).args, [
    "--print", "--mode", "auto", "--output-format", "text", "--model", "gemini-4-neon", "--effort", "high",
  ]);

  const codex = parseRunnerSpec("codex:swe-2.1");
  assert.deepEqual(buildInvocation(codex, { repo: "/r", promptFile: "/p.md" }).args, [
    "exec", "-C", "/r", "-s", "workspace-write", "-m", "swe-2.1", "-",
  ]);

  const claude = parseRunnerSpec("claude:sonnet");
  assert.deepEqual(buildInvocation(claude, { repo: "/r", promptFile: "/p.md" }).args, [
    "--print", "--permission-mode", "bypassPermissions", "--model", "sonnet",
  ]);

  const oc = parseRunnerSpec("opencode:opencode-go/kimi-k3");
  assert.equal(buildInvocation(oc, { repo: "/r", promptFile: "/p.md" }).useStdin, false);
  assert.ok(buildInvocation(oc, { repo: "/r", promptFile: "/p.md" }).args.includes("opencode-go/kimi-k3"));

  assert.equal(detectVerdict(0, "tests ok\nVERDICT: PASS\n"), "PASS");
  assert.equal(detectVerdict(0, "broken\nVERDICT: FAIL\n"), "FAIL");
  assert.equal(detectVerdict(1, "VERDICT: PASS\n"), "FAIL");
  assert.equal(detectVerdict(0, "Tests did not run\n"), "FAIL");
  assert.equal(detectVerdict(0, "VERDICT: PASS\nError: tests did not run\n"), "FAIL");
  assert.equal(detectVerdict(0, "VERDICT: PASS because it ran\n"), "FAIL");
});

test("happy path decouples build and test, pauses for human, and approves", async () => {
  const { dir, repo, stateDir } = makeTempGitRepo();
  try {
    const builder = writeStubScript(
      dir,
      "builder.mjs",
      [
        "import { writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "writeFileSync(join(process.env.PHASE_REPO, 'app.txt'), 'v2\\n', 'utf8');",
        "console.log('1. GOAL\\nUpdate app.txt to v2\\n2. CHANGED_FILES\\napp.txt');",
      ].join("\n"),
    );
    const tester = writeStubScript(
      dir,
      "tester.mjs",
      [
        "import { readFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "const prompt = readFileSync(process.env.PHASE_PROMPT_FILE, 'utf8');",
        "const content = readFileSync(join(process.env.PHASE_REPO, 'app.txt'), 'utf8').trim();",
        "if (!prompt.includes('Update app.txt to v2') || content !== 'v2') { console.log('VERDICT: FAIL'); process.exit(0); }",
        "console.log('All tests green\\nVERDICT: PASS');",
      ].join("\n"),
    );

    const { stateFile } = createRun({
      repo,
      task: "Update app.txt to v2",
      builder,
      tester,
      stateDir,
      runId: "happy-1",
    });
    const { state } = await runPipeline(stateFile);
    assert.equal(state.status, "waiting-for-human");
    assert.deepEqual(state.history.map((h) => [h.phase, h.verdict]), [
      ["build", "OK"],
      ["test", "PASS"],
    ]);
    const handoff = readFileSync(state.finalHandoffFile, "utf8");
    assert.match(handoff, /waiting-for-human/);
    assert.match(handoff, /app\.txt/);

    const approved = approveRun(stateFile);
    assert.equal(approved.status, "approved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failing test triggers fresh fixer session, loops back to test, and supports human revision", async () => {
  const { dir, repo, stateDir } = makeTempGitRepo();
  try {
    const builder = writeStubScript(
      dir,
      "builder.mjs",
      [
        "import { writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "writeFileSync(join(process.env.PHASE_REPO, 'app.txt'), 'buggy\\n', 'utf8');",
        "console.log('GOAL: ship feature');",
      ].join("\n"),
    );
    const tester = writeStubScript(
      dir,
      "tester.mjs",
      [
        "import { readFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "const val = readFileSync(join(process.env.PHASE_REPO, 'app.txt'), 'utf8').trim();",
        "if (val === 'fixed' || val === 'revised') { console.log('VERDICT: PASS'); process.exit(0); }",
        "console.log('AssertionError: expected fixed got ' + val + '\\nVERDICT: FAIL');",
      ].join("\n"),
    );
    const fixer = writeStubScript(
      dir,
      "fixer.mjs",
      [
        "import { readFileSync, writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "const prompt = readFileSync(process.env.PHASE_PROMPT_FILE, 'utf8');",
        "const next = prompt.includes('make it revised') ? 'revised\\n' : 'fixed\\n';",
        "writeFileSync(join(process.env.PHASE_REPO, 'app.txt'), next, 'utf8');",
        "console.log('Applied fix: ' + next.trim());",
      ].join("\n"),
    );

    const { stateFile } = createRun({
      repo,
      task: "Ship feature",
      builder,
      tester,
      fixer,
      stateDir,
      runId: "fix-loop-1",
    });
    const first = await runPipeline(stateFile);
    assert.equal(first.state.status, "waiting-for-human");
    assert.deepEqual(first.state.history.map((h) => [h.phase, h.round, h.verdict]), [
      ["build", 1, "OK"],
      ["test", 1, "FAIL"],
      ["fix", 1, "OK"],
      ["test", 2, "PASS"],
    ]);

    const revised = await reviseRun(stateFile, "make it revised");
    assert.equal(revised.state.status, "waiting-for-human");
    assert.equal(readFileSync(join(repo, "app.txt"), "utf8").trim(), "revised");
    assert.deepEqual(revised.state.history.slice(-2).map((h) => [h.phase, h.verdict]), [
      ["fix", "OK"],
      ["test", "PASS"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resume continues from saved phase after a crash without repeating build", async () => {
  const { dir, repo, stateDir } = makeTempGitRepo();
  try {
    const buildCountFile = join(dir, "build-count.txt");
    const builder = writeStubScript(
      dir,
      "builder.mjs",
      [
        "import { appendFileSync } from 'node:fs';",
        `appendFileSync(${JSON.stringify(buildCountFile)}, '1\\n', 'utf8');`,
        "console.log('GOAL: resume test');",
      ].join("\n"),
    );
    const tester = writeStubScript(
      dir,
      "tester.mjs",
      "console.log('VERDICT: PASS');",
    );

    const { stateFile } = createRun({
      repo,
      task: "Resume check",
      builder,
      tester,
      stateDir,
      runId: "resume-1",
    });
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    state.phase = "test";
    writeFileSync(state.handoffFile, "GOAL: already built\n", "utf8");
    writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");

    const resumed = await resumeRun(stateFile);
    assert.equal(resumed.state.status, "waiting-for-human");
    assert.deepEqual(resumed.state.history.map((h) => h.phase), ["test"]);
    assert.throws(() => readFileSync(buildCountFile, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deterministic testCmd overrides a false VERDICT: PASS from the tester", async () => {
  const { dir, repo, stateDir } = makeTempGitRepo();
  try {
    const builder = writeStubScript(dir, "b.mjs", "console.log('GOAL: built');");
    const lyingTester = writeStubScript(dir, "t.mjs", "console.log('VERDICT: PASS');");
    const fixer = writeStubScript(
      dir,
      "f.mjs",
      [
        "import { writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "writeFileSync(join(process.env.PHASE_REPO, 'ok.flag'), '1', 'utf8');",
        "console.log('created ok.flag');",
      ].join("\n"),
    );
    const checkScript = join(dir, "check.mjs");
    writeFileSync(
      checkScript,
      "import { existsSync } from 'node:fs'; import { join } from 'node:path'; if (!existsSync(join(process.env.PHASE_REPO, 'ok.flag'))) { console.error('missing ok.flag'); process.exit(1); }",
      "utf8",
    );

    const { stateFile } = createRun({
      repo,
      task: "Ground truth test check",
      builder,
      tester: lyingTester,
      fixer,
      testCmd: `"${process.execPath}" "${checkScript}"`,
      stateDir,
      runId: "test-cmd-1",
    });
    const res = await runPipeline(stateFile);
    assert.equal(res.state.status, "waiting-for-human");
    assert.deepEqual(res.state.history.map((h) => [h.phase, h.verdict]), [
      ["build", "OK"],
      ["test", "FAIL"],
      ["fix", "OK"],
      ["test", "PASS"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
