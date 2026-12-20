#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_HANDOFF_CHARS = 6000;
const MAX_DIFF_CHARS = 12000;
const MAX_FAILURE_TAIL_CHARS = 8000;

export function defaultStateRoot() {
  if (process.env.PHASE_RUNNER_STATE_DIR) return process.env.PHASE_RUNNER_STATE_DIR;
  return join(tmpdir(), "workflow-tools", "phase-runner");
}

function cleanText(text) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\r/g, "");
}

function clipText(text, maxChars, filePath) {
  if (text.length <= maxChars) return text;
  const note = filePath ? `\n[clipped to ${maxChars} chars; full text at ${filePath}]` : `\n[clipped to ${maxChars} chars]`;
  return text.slice(0, maxChars) + note;
}

function tailText(text, maxChars, filePath) {
  if (text.length <= maxChars) return text;
  const note = filePath ? `[showing last ${maxChars} chars; full log at ${filePath}]\n` : `[showing last ${maxChars} chars]\n`;
  return note + text.slice(text.length - maxChars);
}

function writeAtomicJson(filePath, value) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function gitSafe(repo, args) {
  try {
    return execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  } catch {
    return "";
  }
}

export function parseRunnerSpec(spec) {
  if (!spec || typeof spec !== "string") {
    throw new Error("runner spec must be a non-empty string");
  }
  if (spec.startsWith("cmd:")) {
    const command = spec.slice(4).trim();
    if (!command) throw new Error("cmd: runner spec requires a command");
    return { backend: "cmd", command, raw: spec };
  }
  const idx = spec.indexOf(":");
  const backend = (idx === -1 ? spec : spec.slice(0, idx)).trim().toLowerCase();
  const rest = idx === -1 ? "" : spec.slice(idx + 1).trim();
  if (!["agy", "claude", "codex", "opencode"].includes(backend)) {
    throw new Error(`unknown backend "${backend}" (use agy, claude, codex, opencode, or cmd:<command>)`);
  }
  if (backend === "agy") {
    const parts = rest ? rest.split(":") : [];
    const model = parts[0] || "";
    const effort = parts[1] || "";
    return { backend, model, effort, raw: spec };
  }
  return { backend, model: rest, effort: "", raw: spec };
}

export function buildInvocation(spec, { repo, promptFile }) {
  const isWin = process.platform === "win32";
  if (spec.backend === "cmd") {
    return {
      command: spec.command,
      args: [],
      shell: true,
      useStdin: true,
    };
  }
  if (spec.backend === "agy") {
    const args = ["--print", "--mode", "auto", "--output-format", "text"];
    if (spec.model) args.push("--model", spec.model);
    if (spec.effort) args.push("--effort", spec.effort);
    return { command: "agy", args, shell: false, useStdin: true };
  }
  if (spec.backend === "claude") {
    const args = ["--print", "--permission-mode", "bypassPermissions"];
    if (spec.model) args.push("--model", spec.model);
    return { command: "claude", args, shell: isWin, useStdin: true };
  }
  if (spec.backend === "codex") {
    const args = ["exec", "-C", repo, "-s", "workspace-write"];
    if (spec.model) args.push("-m", spec.model);
    args.push("-");
    return { command: "codex", args, shell: isWin, useStdin: true };
  }
  if (spec.backend === "opencode") {
    const args = ["run", "--auto", "-f", promptFile];
    if (spec.model) args.push("-m", spec.model);
    args.push("Read and follow the instructions in the attached file.");
    return { command: "opencode", args, shell: isWin, useStdin: false };
  }
  throw new Error(`unsupported backend: ${spec.backend}`);
}

export function detectVerdict(exitCode, output) {
  if (exitCode !== 0) return "FAIL";
  const last = output.trimEnd().split("\n").pop() ?? "";
  const m = last.match(/^\s*VERDICT\s*:\s*(PASS|FAIL)\s*$/i);
  return m ? m[1].toUpperCase() : "FAIL";
}

function repoContext(repo, baseCommit) {
  const head = gitSafe(repo, ["rev-parse", "--short", "HEAD"]);
  const status = gitSafe(repo, ["status", "--short"]);
  const diffRange = baseCommit ? [baseCommit] : [];
  const stat = gitSafe(repo, ["diff", "--stat", ...diffRange]);
  const diff = gitSafe(repo, ["diff", ...diffRange]);
  return { head, status, stat, diff };
}

function buildPromptText(state, phase) {
  const ctx = repoContext(state.repo, state.baseCommit);
  const diffExcerpt = clipText(ctx.diff || "(no tracked diff)", MAX_DIFF_CHARS, "");
  const handoff = existsSync(state.handoffFile)
    ? clipText(readFileSync(state.handoffFile, "utf8"), MAX_HANDOFF_CHARS, state.handoffFile)
    : "(none yet)";

  if (phase === "build") {
    return [
      "You are the Builder phase in a decoupled Build, Test, Fix pipeline.",
      "Do not spawn test subagents or wait on external sessions. Finish the implementation, run fast local checks, and exit.",
      "",
      `Repository: ${state.repo}`,
      `Base commit: ${state.baseCommit || "(not a git repo)"}`,
      "",
      "Task:",
      state.task,
      "",
      "End your final reply with a compact handoff under these headings:",
      "1. GOAL",
      "2. CHANGED_FILES",
      "3. CHECKS_RUN",
      "4. RISKS_AND_OPEN_WORK",
      "5. NEXT_FOR_TESTER",
    ].join("\n");
  }

  if (phase === "test") {
    return [
      "You are the independent Tester phase in a decoupled Build, Test, Fix pipeline.",
      "Treat the builder handoff as hearsay until you verify it by running tests yourself.",
      "Write or update tests covering the behavior and edge cases, run them, and exit.",
      "",
      `Repository: ${state.repo}`,
      `Base commit: ${state.baseCommit || "(none)"} | Current HEAD: ${ctx.head || "(none)"}`,
      "",
      "Original task:",
      state.task,
      "",
      "Builder handoff:",
      handoff,
      "",
      "Git status:",
      ctx.status || "(clean)",
      "",
      "Diff stat:",
      ctx.stat || "(none)",
      "",
      "Diff excerpt:",
      diffExcerpt,
      "",
      "End your final reply with a short summary of tests run and a final line containing exactly:",
      "VERDICT: PASS",
      "or",
      "VERDICT: FAIL",
    ].join("\n");
  }

  const failureTail = state.lastFailureFile && existsSync(state.lastFailureFile)
    ? tailText(readFileSync(state.lastFailureFile, "utf8"), MAX_FAILURE_TAIL_CHARS, state.lastFailureFile)
    : "(no failure log recorded)";
  const latestFeedback = state.humanFeedback.length > 0
    ? state.humanFeedback[state.humanFeedback.length - 1].text
    : "";

  return [
    `You are the Fixer phase (round ${state.round}) in a decoupled Build, Test, Fix pipeline.`,
    "Fix the failing tests or requested changes without weakening or skipping any valid test, verify locally, and exit.",
    "",
    `Repository: ${state.repo}`,
    `Base commit: ${state.baseCommit || "(none)"} | Current HEAD: ${ctx.head || "(none)"}`,
    "",
    "Original task:",
    state.task,
    "",
    "Builder handoff:",
    handoff,
    latestFeedback ? `\nHuman revision feedback:\n${latestFeedback}\n` : "",
    "Failing test output (bounded tail):",
    failureTail,
    "",
    "Diff stat:",
    ctx.stat || "(none)",
    "",
    "End your final reply with what you fixed, the exact checks you ran, and updated risks.",
  ].join("\n");
}

function writeFinalHandoff(state) {
  const ctx = repoContext(state.repo, state.baseCommit);
  const commits = state.baseCommit
    ? gitSafe(state.repo, ["log", "--oneline", `${state.baseCommit}..HEAD`])
    : "";
  const lines = [
    `# Phase Runner Handoff (${state.runId})`,
    "",
    `- Status: ${state.status}`,
    `- Repo: ${state.repo}`,
    `- Base commit: ${state.baseCommit || "(none)"}`,
    `- Current HEAD: ${ctx.head || "(none)"}`,
    `- Rounds completed: ${state.round}`,
    "",
    "## Goal",
    state.task,
    "",
    "## Commits since base",
    commits || "(none; changes may be uncommitted)",
    "",
    "## Git status",
    ctx.status || "(clean)",
    "",
    "## Diff stat",
    ctx.stat || "(none)",
    "",
    "## Phase history",
  ];
  for (const h of state.history) {
    lines.push(
      `- ${h.phase} (round ${h.round}): exit=${h.exitCode}, verdict=${h.verdict}, ${h.elapsedSec}s, log=${h.logFile}`,
    );
  }
  lines.push(
    "",
    "## Next commands",
    `- Approve: node phase-runner.mjs approve ${state.runId}`,
    `- Request changes: node phase-runner.mjs revise ${state.runId} --feedback "your feedback"`,
  );
  writeFileSync(state.finalHandoffFile, `${lines.join("\n")}\n`, "utf8");
}

async function runProcess({ command, args, shell, useStdin, cwd, env, stdinText, logFile }) {
  const stream = createWriteStream(logFile, { encoding: "utf8" });
  let captured = "";
  const started = Date.now();

  const exitCode = await new Promise((resolvePromise) => {
    let settled = false;
    const finish = (code, errMsg) => {
      if (settled) return;
      settled = true;
      if (errMsg) {
        captured += `${errMsg}\n`;
        stream.write(`${errMsg}\n`);
      }
      stream.end(() => resolvePromise(code));
    };

    const child = spawn(command, args, {
      cwd,
      env,
      shell,
      windowsHide: true,
      stdio: [useStdin ? "pipe" : "ignore", "pipe", "pipe"],
    });

    const onChunk = (buf) => {
      const cleaned = cleanText(buf.toString("utf8"));
      captured += cleaned;
      stream.write(cleaned);
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    child.on("error", (err) => finish(127, `phase-runner: failed to start ${command}: ${err.message}`));
    child.on("close", (code, signal) => finish(code ?? (signal ? 1 : 0), null));

    if (useStdin && child.stdin) {
      child.stdin.write(stdinText, "utf8");
      child.stdin.end();
    }
  });

  return {
    exitCode,
    output: captured,
    elapsedSec: Number(((Date.now() - started) / 1000).toFixed(1)),
  };
}

export async function runPipeline(stateFile, { dryRun = false } = {}) {
  let state = readJson(stateFile);
  const runDir = resolve(stateFile, "..");
  const logsDir = join(runDir, "logs");
  const promptsDir = join(runDir, "prompts");
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(promptsDir, { recursive: true });

  const dryPlan = [];

  while (state.status === "running" && state.phase !== "done") {
    const phase = state.phase;
    const round = state.round;
    const spec = state.runners[phase];
    const promptFile = join(promptsDir, `${phase}-r${round}.md`);
    const logFile = join(logsDir, `${phase}-r${round}.log`);
    const promptText = buildPromptText(state, phase);
    writeFileSync(promptFile, promptText, "utf8");
    const inv = buildInvocation(spec, { repo: state.repo, promptFile });

    if (dryRun) {
      dryPlan.push({ phase, round, backend: spec.backend, command: inv.command, args: inv.args, promptFile });
      if (phase === "build") {
        state.phase = "test";
      } else {
        state.phase = "done";
        state.status = "waiting-for-human";
      }
      continue;
    }

    const startedAt = new Date().toISOString();
    const headBefore = gitSafe(state.repo, ["rev-parse", "--short", "HEAD"]);
    const env = {
      ...process.env,
      PHASE_PROMPT_FILE: promptFile,
      PHASE_REPO: state.repo,
      PHASE_STEP: phase,
      PHASE_ROUND: String(round),
      PHASE_STATE_DIR: runDir,
    };

    const res = await runProcess({
      ...inv,
      cwd: state.repo,
      env,
      stdinText: promptText,
      logFile,
    });
    const headAfter = gitSafe(state.repo, ["rev-parse", "--short", "HEAD"]);
    let verdict = phase === "test" ? detectVerdict(res.exitCode, res.output) : res.exitCode === 0 ? "OK" : "FAIL";
    let testCmdLog = "";

    if (phase === "test" && verdict === "PASS" && state.testCmd) {
      testCmdLog = join(logsDir, `test-cmd-r${round}.log`);
      const cmdRes = await runProcess({
        command: state.testCmd,
        args: [],
        shell: true,
        useStdin: false,
        cwd: state.repo,
        env,
        stdinText: "",
        logFile: testCmdLog,
      });
      if (cmdRes.exitCode !== 0) {
        verdict = "FAIL";
        state.lastFailureFile = testCmdLog;
      }
    }

    state.history.push({
      phase,
      round,
      startedAt,
      endedAt: new Date().toISOString(),
      elapsedSec: res.elapsedSec,
      exitCode: res.exitCode,
      verdict,
      headBefore,
      headAfter,
      promptFile,
      logFile: testCmdLog || logFile,
    });

    if (phase === "build") {
      writeFileSync(state.handoffFile, clipText(res.output, MAX_HANDOFF_CHARS, logFile), "utf8");
      if (res.exitCode !== 0) {
        state.status = "failed";
      } else {
        state.phase = "test";
      }
    } else if (phase === "test") {
      if (verdict === "PASS") {
        state.phase = "done";
        state.status = "waiting-for-human";
      } else {
        if (!testCmdLog) state.lastFailureFile = logFile;
        if (state.round > state.maxFixRounds) {
          state.status = "waiting-for-human";
          state.phase = "done";
        } else {
          state.phase = "fix";
        }
      }
    } else if (phase === "fix") {
      if (res.exitCode !== 0) {
        state.status = "failed";
      } else {
        state.round += 1;
        state.phase = "test";
      }
    }

    state.updatedAt = new Date().toISOString();
    writeAtomicJson(stateFile, state);
  }

  if (dryRun) {
    return { state, dryPlan };
  }

  writeFinalHandoff(state);
  return { state, dryPlan };
}

export function createRun({
  repo,
  task,
  builder = "agy",
  tester = "codex",
  fixer = "",
  testCmd = "",
  maxFixRounds = 2,
  stateDir = defaultStateRoot(),
  runId = "",
}) {
  const absRepo = resolve(repo);
  if (!existsSync(absRepo)) throw new Error(`repo path does not exist: ${absRepo}`);
  if (!task || !task.trim()) throw new Error("task must not be empty");
  const id = runId || `run-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
  const runDir = join(stateDir, id);
  mkdirSync(runDir, { recursive: true });
  const buildSpec = parseRunnerSpec(builder);
  const testSpec = parseRunnerSpec(tester);
  const fixSpec = parseRunnerSpec(fixer || builder);
  const now = new Date().toISOString();
  const state = {
    runId: id,
    repo: absRepo,
    task: task.trim(),
    createdAt: now,
    updatedAt: now,
    status: "running",
    phase: "build",
    round: 1,
    maxFixRounds,
    runners: { build: buildSpec, test: testSpec, fix: fixSpec },
    testCmd,
    baseCommit: gitSafe(absRepo, ["rev-parse", "HEAD"]),
    handoffFile: join(runDir, "handoff-build.md"),
    finalHandoffFile: join(runDir, "handoff-final.md"),
    lastFailureFile: "",
    humanFeedback: [],
    history: [],
  };
  const stateFile = join(runDir, "state.json");
  writeAtomicJson(stateFile, state);
  return { stateFile, state };
}

export function approveRun(stateFile) {
  const state = readJson(stateFile);
  state.status = "approved";
  state.updatedAt = new Date().toISOString();
  writeAtomicJson(stateFile, state);
  writeFinalHandoff(state);
  return state;
}

export async function resumeRun(stateFile, opts = {}) {
  const state = readJson(stateFile);
  if (state.status === "failed" && state.phase !== "done") {
    state.status = "running";
    state.updatedAt = new Date().toISOString();
    writeAtomicJson(stateFile, state);
  }
  return runPipeline(stateFile, opts);
}

export async function reviseRun(stateFile, feedback, opts = {}) {
  const state = readJson(stateFile);
  if (!feedback || !feedback.trim()) throw new Error("feedback must not be empty");
  state.humanFeedback.push({ at: new Date().toISOString(), text: feedback.trim() });
  state.status = "running";
  state.phase = "fix";
  state.maxFixRounds = Math.max(state.maxFixRounds, state.round + 1);
  state.updatedAt = new Date().toISOString();
  writeAtomicJson(stateFile, state);
  return runPipeline(stateFile, opts);
}

const USAGE = `Usage: node phase-runner.mjs <command> [options]

Commands:
  start --repo <path> --task <text|@file> [--builder <spec>] [--tester <spec>]
        [--fixer <spec>] [--test-cmd <cmd>] [--max-fix-rounds <n>]
        [--state-dir <path>] [--run-id <id>] [--dry-run]
  resume <runId> [--state-dir <path>] [--dry-run]
  status <runId> [--state-dir <path>]
  approve <runId> [--state-dir <path>]
  revise <runId> --feedback <text> [--state-dir <path>] [--dry-run]

Runner specs:
  agy[:model[:effort]]    Antigravity CLI (default builder)
  claude[:model]          Claude Code CLI
  codex[:model]           Codex CLI (default tester)
  opencode[:prov/model]   OpenCode CLI
  cmd:<shell command>     Custom command (reads prompt on stdin and PHASE_PROMPT_FILE)`;

function parseCli(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const positionals = [];
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === "--dry-run") {
      flags.dryRun = true;
    } else if (token.startsWith("--")) {
      flags[token.slice(2)] = rest[++i] ?? "";
    } else {
      positionals.push(token);
    }
  }
  return { cmd, flags, positionals };
}

async function main() {
  const { cmd, flags, positionals } = parseCli(process.argv.slice(2));
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  const stateDir = flags["state-dir"] || defaultStateRoot();

  if (cmd === "start") {
    let task = flags.task || "";
    if (task.startsWith("@")) task = readFileSync(task.slice(1), "utf8");
    const { stateFile } = createRun({
      repo: flags.repo || process.cwd(),
      task,
      builder: flags.builder || "agy",
      tester: flags.tester || "codex",
      fixer: flags.fixer || "",
      testCmd: flags["test-cmd"] || "",
      maxFixRounds: Number.parseInt(flags["max-fix-rounds"] ?? "2", 10),
      stateDir,
      runId: flags["run-id"] || "",
    });
    const res = await runPipeline(stateFile, { dryRun: Boolean(flags.dryRun) });
    if (flags.dryRun) {
      console.log(JSON.stringify({ runId: res.state.runId, dryPlan: res.dryPlan }, null, 2));
    } else {
      console.log(`run=${res.state.runId} status=${res.state.status} handoff=${res.state.finalHandoffFile}`);
    }
    process.exit(res.state.status === "failed" ? 1 : 0);
  }

  const runId = positionals[0];
  if (!runId) {
    console.error(`phase-runner: ${cmd} requires <runId>`);
    process.exit(2);
  }
  const stateFile = join(stateDir, runId, "state.json");
  if (!existsSync(stateFile)) {
    console.error(`phase-runner: unknown run ${runId} (${stateFile})`);
    process.exit(2);
  }

  if (cmd === "status") {
    const s = readJson(stateFile);
    console.log(JSON.stringify({
      runId: s.runId,
      status: s.status,
      phase: s.phase,
      round: s.round,
      finalHandoffFile: s.finalHandoffFile,
      history: s.history.map((h) => ({ phase: h.phase, round: h.round, exitCode: h.exitCode, verdict: h.verdict, elapsedSec: h.elapsedSec })),
    }, null, 2));
    return;
  }

  if (cmd === "approve") {
    const s = approveRun(stateFile);
    console.log(`run=${s.runId} status=${s.status}`);
    return;
  }

  if (cmd === "resume") {
    const res = await resumeRun(stateFile, { dryRun: Boolean(flags.dryRun) });
    console.log(`run=${res.state.runId} status=${res.state.status} handoff=${res.state.finalHandoffFile}`);
    process.exit(res.state.status === "failed" ? 1 : 0);
  }

  if (cmd === "revise") {
    const res = await reviseRun(stateFile, flags.feedback || "", { dryRun: Boolean(flags.dryRun) });
    console.log(`run=${res.state.runId} status=${res.state.status} handoff=${res.state.finalHandoffFile}`);
    process.exit(res.state.status === "failed" ? 1 : 0);
  }

  console.error(`phase-runner: unknown command "${cmd}"`);
  process.exit(2);
}

const isEntrypoint = process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`phase-runner: ${err.message}`);
    process.exit(2);
  });
}
