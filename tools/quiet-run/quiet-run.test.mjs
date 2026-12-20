import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { cleanOutput, cmdQuote, parseArgs, runQuiet } from "./quiet-run.mjs";

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), "quiet-run-test-"));
}

test("passing verbose command collapses stdout and saves full log", async () => {
  const dir = makeTempDir();
  try {
    const script = [
      "for (let i = 1; i <= 400; i++) console.log('line ' + i + ' passing detail');",
      "console.log('400 passed in 1.2s');",
    ].join(" ");
    const res = await runQuiet({
      tail: 20,
      maxBytes: 8000,
      logDir: dir,
      label: "unit-suite",
      shell: false,
      command: [process.execPath, "-e", script],
    });
    assert.equal(res.exitCode, 0);
    assert.equal(res.stats.totalLines, 401);
    assert.match(res.output, /^PASS unit-suite /);
    assert.match(res.output, /400 passed in 1\.2s/);
    assert.ok(res.output.split("\n").length <= 5);
    const saved = readFileSync(res.logPath, "utf8");
    assert.match(saved, /line 1 passing detail/);
    assert.match(saved, /line 400 passing detail/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failing verbose command keeps exit code, highlights errors and tail, and caps size", async () => {
  const dir = makeTempDir();
  try {
    const script = [
      "for (let i = 1; i <= 150; i++) console.log('ok step ' + i);",
      "console.error('AssertionError: expected 200 to equal 500');",
      "for (let i = 1; i <= 30; i++) console.log('trailing line ' + i);",
      "process.exitCode = 3;",
    ].join(" ");
    const res = await runQuiet({
      tail: 10,
      maxBytes: 4000,
      logDir: dir,
      label: "failing-suite",
      shell: false,
      command: [process.execPath, "-e", script],
    });
    assert.equal(res.exitCode, 3);
    assert.match(res.output, /^FAIL failing-suite \(exit 3,/);
    assert.match(res.output, /AssertionError: expected 200 to equal 500/);
    assert.match(res.output, /trailing line 30/);
    assert.doesNotMatch(res.output, /ok step 5\b/);
    assert.ok(Buffer.byteLength(res.output, "utf8") <= 4000);
    const saved = readFileSync(res.logPath, "utf8");
    assert.match(saved, /ok step 5\b/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cleanOutput strips ANSI escape sequences and carriage returns", () => {
  const raw = "\x1b[32mPASS\x1b[0m\r\n\x1b]0;title\x07ok\r\n";
  assert.equal(cleanOutput(raw), "PASS\nok\n");
});

test("parseArgs parses options before separator and command after", () => {
  const parsed = parseArgs(["--tail", "25", "--label", "build", "--", "npm", "run", "test"]);
  assert.equal(parsed.tail, 25);
  assert.equal(parsed.label, "build");
  assert.deepEqual(parsed.command, ["npm", "run", "test"]);
});

test("missing executable returns exit 127 without throwing", async () => {
  const dir = makeTempDir();
  try {
    const res = await runQuiet({
      tail: 10,
      maxBytes: 4000,
      logDir: dir,
      label: "missing",
      shell: false,
      command: ["definitely-missing-binary-xyz-999"],
    });
    assert.equal(res.exitCode, 127);
    assert.match(res.output, /failed to start/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runs when started through a linked directory", async () => {
  const { spawnSync } = await import("node:child_process");
  const { symlinkSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = makeTempDir();
  try {
    const link = join(dir, "linked");
    symlinkSync(dirname(fileURLToPath(import.meta.url)), link, "junction");
    const res = spawnSync(process.execPath, [join(link, "quiet-run.mjs"), "--log-dir", dir, "--", process.execPath, "-e", "process.exit(3)"], { encoding: "utf8" });
    assert.equal(res.status, 3);
    assert.match(res.stdout, /FAIL/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseArgs accepts positive seconds and preserves command options", () => {
  const command = ["tool", "--timeout", "9"];
  for (const seconds of ["3", "0.25"]) {
    const parsed = parseArgs(["--timeout", seconds, "--", ...command]);
    assert.equal(parsed.timeout, Number(seconds));
    assert.deepEqual(parsed.command, command);
  }
  assert.deepEqual(parseArgs(["--", ...command]).command, command);
});

test("parseArgs rejects missing, nonpositive and invalid timeouts", () => {
  assert.throws(() => parseArgs(["--timeout"]), /--timeout/);
  for (const value of ["", " ", "0", "-1", "1s", "NaN", "Infinity"]) {
    assert.throws(() => parseArgs(["--timeout", value, "--", "tool"]), /--timeout/, value);
  }
});

test("timeout preserves early errors and the final partial line", async () => {
  const dir = makeTempDir();
  try {
    const started = performance.now();
    const res = await runQuiet({
      timeout: 0.5,
      tail: 1,
      logDir: dir,
      label: "slow",
      command: [process.execPath, "-e", "process.stdout.write('AssertionError: mismatch\\nprogress\\nstill waiting'); setTimeout(() => {}, 10000)"],
    });
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 450 && elapsed < 5000, `Timeout took ${elapsed} ms`);
    assert.equal(res.exitCode, 124);
    assert.equal(res.timedOut, true);
    assert.match(res.output, /^TIMEOUT slow \(after 0\.5s, /);
    assert.ok(res.output.split("\n")[0].endsWith(`; log: ${res.logPath})`));
    assert.match(res.output, /AssertionError: mismatch[\s\S]*still waiting/);
    assert.doesNotMatch(res.output, /progress/);
    assert.deepEqual(res.stats.tail, ["still waiting"]);
    assert.equal(readFileSync(res.logPath, "utf8"), "AssertionError: mismatch\nprogress\nstill waiting");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fast commands keep PASS and FAIL even when the command itself exits 124", async () => {
  const dir = makeTempDir();
  try {
    for (const code of [0, 124]) {
      const res = await runQuiet({
        timeout: 5,
        logDir: dir,
        label: "fast",
        command: [process.execPath, "-e", `process.exit(${code})`],
      });
      assert.equal(res.exitCode, code);
      assert.ok(!res.timedOut);
      assert.match(res.output, code === 0 ? /^PASS fast / : /^FAIL fast \(exit 124,/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a timeout longer than the Node timer range does not stop a fast command", async () => {
  const dir = makeTempDir();
  try {
    const res = await runQuiet({
      timeout: 2592000,
      logDir: dir,
      label: "monthly",
      command: [process.execPath, "-e", "console.log('done')"],
    });
    assert.equal(res.exitCode, 0);
    assert.match(res.output, /^PASS monthly /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI exits 124 and prints the timeout summary", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const dir = makeTempDir();
  try {
    const cli = fileURLToPath(new URL("./quiet-run.mjs", import.meta.url));
    const res = spawnSync(process.execPath, [
      cli, "--log-dir", dir, "--label", "cli", "--timeout", "0.25",
      "--", process.execPath, "-e", "setTimeout(() => {}, 10000)",
    ], { encoding: "utf8", timeout: 5000 });
    assert.ifError(res.error);
    assert.equal(res.status, 124);
    assert.match(res.stdout, /^TIMEOUT cli \(after 0\.25s, /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shell timeout gives the child time to clean up and then kills it despite open pipes", {
  skip: process.platform !== "linux",
}, async () => {
  const { setTimeout: delay } = await import("node:timers/promises");
  const dir = makeTempDir();
  let pid;
  function running() {
    try {
      return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") return false;
      throw err;
    }
  }
  try {
    const script = [
      'process.once("SIGTERM", () => setTimeout(() => require("node:fs").writeFileSync(process.argv[1], "done"), 1000));',
      'console.log(process.pid);',
      'setTimeout(() => {}, 10000);',
    ].join(" ");
    const started = performance.now();
    const res = await runQuiet({
      timeout: 0.75,
      shell: true,
      logDir: dir,
      label: "tree",
      command: [`"${process.execPath}" -e '${script}' "${join(dir, "cleanup")}" & wait`],
    });
    const saved = readFileSync(res.logPath, "utf8");
    assert.match(saved, /^[1-9]\d*\n/);
    pid = Number(saved.split("\n")[0]);
    assert.equal(res.exitCode, 124);
    assert.ok(performance.now() - started < 5000, "quiet-run waited for the open pipes");
    for (let i = 0; i < 20 && running(); i++) await delay(50);
    assert.ok(!running(), `Shell child ${pid} is still running`);
    assert.ok((await import("node:fs")).existsSync(join(dir, "cleanup")), "Allow the child one second to clean up after SIGTERM");
  } finally {
    if (pid && running()) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI preserves a fast failure just above the timer limit", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const dir = makeTempDir();
  try {
    const cli = fileURLToPath(new URL("./quiet-run.mjs", import.meta.url));
    const res = spawnSync(process.execPath, [
      cli, "--log-dir", dir, "--label", "fast", "--timeout", "2147484",
      "--", process.execPath, "-e", "console.error('bad input'); process.exitCode = 7",
    ], { encoding: "utf8", timeout: 5000 });
    assert.ifError(res.error);
    assert.equal(res.status, 7);
    assert.match(res.stdout, /^FAIL fast \(exit 7,/);
    assert.match(res.stdout, /bad input/);
    assert.doesNotMatch(res.stderr, /TimeoutOverflowWarning/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shell child can finish cleanup after both output pipes close", {
  skip: process.platform === "win32",
}, async () => {
  const dir = makeTempDir();
  try {
    const marker = join(dir, "cleanup");
    const script = [
      'exec >/dev/null 2>&1',
      'trap "sleep 1; echo done > \\"$1\\"; exit 0" TERM',
      'sleep 10 & wait',
    ].join("; ");
    const res = await runQuiet({
      timeout: 0.75,
      shell: true,
      logDir: dir,
      label: "cleanup",
      command: [`sh -c '${script}' sh "${marker}" & wait`],
    });
    assert.equal(res.exitCode, 124);
    assert.equal(res.timedOut, true);
    assert.equal(readFileSync(marker, "utf8"), "done\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  test(`CLI forwards ${signal} to the timed command and its child on Linux`, {
    skip: process.platform !== "linux",
  }, async () => {
    const { spawn } = await import("node:child_process");
    const { once } = await import("node:events");
    const { existsSync } = await import("node:fs");
    const { setTimeout: delay } = await import("node:timers/promises");
    const { fileURLToPath } = await import("node:url");
    const dir = makeTempDir();
    const ready = join(dir, "ready");
    const cli = fileURLToPath(new URL("./quiet-run.mjs", import.meta.url));
    const worker = [
      `process.once("${signal}", () => { console.log("received ${signal}"); process.exitCode = 1; clearTimeout(timer); });`,
      'const timer = setTimeout(() => {}, 15000);',
      'require("node:fs").writeFileSync(process.argv[1], String(process.ppid));',
    ].join(" ");
    const command = 'require("node:child_process").spawn(process.execPath, ["-e", ...process.argv.slice(1)], { stdio: "inherit" })';
    const wrapper = spawn(process.execPath, [
      cli, "--log-dir", dir, "--label", "interrupt", "--timeout", "30",
      "--", process.execPath, "-e", command, worker, ready,
    ], { timeout: 8000, killSignal: "SIGKILL" });
    const closed = once(wrapper, "close");
    let output = "";
    wrapper.stdout.on("data", chunk => { output += chunk; });
    let pid;
    try {
      for (let i = 0; i < 150 && !pid; i++) {
        await delay(20);
        if (existsSync(ready)) pid = Number(readFileSync(ready, "utf8"));
      }
      assert.ok(pid > 1, "The command and its child must be ready before signaling quiet-run");
      assert.ok(wrapper.kill(signal));
      const [code, killedBy] = await closed;
      assert.equal(killedBy, null);
      assert.ok(code !== 0 && code !== 124);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.ok(output.startsWith(`FAIL interrupt (signal ${signal},`), output);
      assert.ok(output.includes(`received ${signal}`), output);
    } finally {
      if (wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill("SIGKILL");
      if (pid > 1) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch (err) {
          if (err.code !== "ESRCH") throw err;
        }
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("a .cmd command on Windows runs without --shell", { skip: process.platform !== "win32" }, async () => {
  const dir = makeTempDir();
  const saved = process.env.PATH;
  try {
    writeFileSync(join(dir, "wt-hello.cmd"), "@echo off\r\necho hello %~1\r\nexit /b 3\r\n");
    process.env.PATH = `${dir};${saved}`;
    const res = await runQuiet({ tail: 5, maxBytes: 8000, logDir: dir, label: "cmd", shell: false, command: ["wt-hello", "big world"] });
    assert.equal(res.exitCode, 3);
    assert.match(readFileSync(res.logPath, "utf8"), /hello big world/);
  } finally {
    process.env.PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cmdQuote quotes only what cmd.exe would split", () => {
  assert.equal(cmdQuote("--version"), "--version");
  assert.equal(cmdQuote("a b"), '"a b"');
  assert.equal(cmdQuote('say "hi"'), '"say ""hi"""');
  assert.equal(cmdQuote("a&b"), '"a&b"');
});
