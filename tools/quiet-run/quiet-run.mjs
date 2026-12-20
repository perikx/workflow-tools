#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TAIL = 60;
const DEFAULT_MAX_BYTES = 12000;
const MAX_LINE_CHARS = 400;
const TIMEOUT_EXIT_CODE = 124;
const KILL_GRACE_MS = 2000;
const PIPE_DRAIN_MS = 500;
const MAX_TIMER_MS = 2147483647;

const SUMMARY_PATTERNS = [
  /^\s*Ran \d+ tests? in /i,
  /^\s*(OK|FAILED)\b/,
  /^\s*(Tests|Test Files|Suites):/i,
  /^\s*#\s*(tests|suites|pass|fail|skipped)\s+\d+/i,
  /\b\d+\s+(passed|failed|passing|failing)\b/i,
  /\bFound \d+ errors?\b/i,
  /^\s*Done in \d/i,
];

const FAILURE_PATTERNS = [
  /\bFAIL\b/,
  /\bERROR\b/,
  /\bAssertionError\b/,
  /\b(TypeError|ReferenceError|SyntaxError|RangeError)\b/,
  /\berror TS\d+\b/,
  /^\s*not ok \d+/,
  /^\s*Traceback \(most recent call last\):/,
  /^\s*(Expected|Received|Actual):/,
  /^\s*E\s+\S/,
];

export function cleanOutput(text) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\r/g, "");
}

export function defaultLogDir() {
  if (process.env.QUIET_RUN_LOG_DIR) return process.env.QUIET_RUN_LOG_DIR;
  return join(tmpdir(), "workflow-tools", "quiet-run");
}

function sanitizeLabel(label) {
  return (label || "cmd").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 40) || "cmd";
}

function clipLine(line, maxChars = MAX_LINE_CHARS) {
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars)} [... +${line.length - maxChars} chars]`;
}

export function parseArgs(argv) {
  const opts = {
    tail: DEFAULT_TAIL,
    maxBytes: DEFAULT_MAX_BYTES,
    logDir: defaultLogDir(),
    label: "",
    shell: false,
    timeout: 0,
    command: [],
  };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--") {
      opts.command = argv.slice(i + 1);
      break;
    }
    if (arg === "--tail") {
      opts.tail = Math.max(1, Number.parseInt(argv[++i] ?? "", 10) || DEFAULT_TAIL);
      i += 1;
      continue;
    }
    if (arg === "--max-bytes") {
      opts.maxBytes = Math.max(512, Number.parseInt(argv[++i] ?? "", 10) || DEFAULT_MAX_BYTES);
      i += 1;
      continue;
    }
    if (arg === "--log-dir") {
      opts.logDir = argv[++i] ?? opts.logDir;
      i += 1;
      continue;
    }
    if (arg === "--label") {
      opts.label = argv[++i] ?? "";
      i += 1;
      continue;
    }
    if (arg === "--timeout") {
      const raw = argv[++i];
      const seconds = Number(raw);
      if (raw === undefined || raw.trim() === "" || !Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`--timeout needs a positive number of seconds, got ${raw ?? "nothing"}`);
      }
      opts.timeout = seconds;
      i += 1;
      continue;
    }
    if (arg === "--shell") {
      opts.shell = true;
      i += 1;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      return opts;
    }
    opts.command = argv.slice(i);
    break;
  }
  if (!opts.label && opts.command.length > 0) {
    opts.label = basename(opts.command[0]);
  }
  return opts;
}

export function createLineTracker(tailLimit = DEFAULT_TAIL) {
  let totalLines = 0;
  let totalBytes = 0;
  let carry = "";
  const tail = [];
  const summaries = [];
  const failures = [];

  function recordLine(rawLine) {
    totalLines += 1;
    const line = rawLine.trimEnd();
    tail.push(line);
    if (tail.length > tailLimit) tail.shift();
    if (line.length > 0 && SUMMARY_PATTERNS.some((p) => p.test(line))) {
      summaries.push(line);
      if (summaries.length > 5) summaries.shift();
    }
    if (line.length > 0 && FAILURE_PATTERNS.some((p) => p.test(line)) && failures.length < 30) {
      failures.push(line);
    }
  }

  return {
    push(chunk) {
      const cleaned = cleanOutput(chunk);
      totalBytes += Buffer.byteLength(cleaned, "utf8");
      const combined = carry + cleaned;
      const parts = combined.split("\n");
      carry = parts.pop() ?? "";
      for (const part of parts) recordLine(part);
      return cleaned;
    },
    finish() {
      if (carry.length > 0) {
        recordLine(carry);
        carry = "";
      }
      return { totalLines, totalBytes, tail, summaries, failures };
    },
  };
}

export function formatSummary({ exitCode, signal, label, elapsedSec, stats, logPath, maxBytes = DEFAULT_MAX_BYTES, timedOut = false, timeoutSec = 0 }) {
  const kb = (stats.totalBytes / 1024).toFixed(1);
  if (exitCode === 0 && !signal && !timedOut) {
    const out = [
      `PASS ${label} (${elapsedSec.toFixed(1)}s, ${stats.totalLines} lines, ${kb} KB; log: ${logPath})`,
    ];
    for (const line of stats.summaries.slice(-3)) {
      out.push(`  ${clipLine(line, 240)}`);
    }
    return out.join("\n");
  }

  const statusText = signal ? `signal ${signal}` : `exit ${exitCode}`;
  const header = timedOut
    ? `TIMEOUT ${label} (after ${timeoutSec}s, ${stats.totalLines} lines, ${kb} KB; log: ${logPath})`
    : `FAIL ${label} (${statusText}, ${elapsedSec.toFixed(1)}s, ${stats.totalLines} lines, ${kb} KB; log: ${logPath})`;
  const tailSet = new Set(stats.tail);
  const extraFailures = stats.failures.filter((line) => !tailSet.has(line)).slice(0, 20);
  const blocks = [header];
  if (extraFailures.length > 0) {
    blocks.push("Error lines:");
    for (const line of extraFailures) blocks.push(clipLine(line));
  }
  if (stats.tail.length > 0) {
    blocks.push(`Last ${stats.tail.length} lines:`);
    for (const line of stats.tail) blocks.push(clipLine(line));
  }

  let text = blocks.join("\n");
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    const suffix = `\n[clipped at ${maxBytes} bytes; read full log: ${logPath}]`;
    const budget = Math.max(200, maxBytes - Buffer.byteLength(suffix, "utf8"));
    text = Buffer.from(text, "utf8").subarray(0, budget).toString("utf8") + suffix;
  }
  return text;
}

function killTree(pid, signal) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {}
}

function groupAlive(pid) {
  if (!pid || process.platform === "win32") return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

export function findWindowsCommand(cmd, env = process.env) {
  if (/[\\/]/.test(cmd) || extname(cmd)) return null;
  const exts = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  for (const dir of (env.PATH || env.Path || "").split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const file = join(dir, cmd + ext.toLowerCase());
      if (existsSync(file)) return file;
    }
  }
  return null;
}

export function cmdQuote(arg) {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;
}

export async function runQuiet(opts) {
  if (!opts.command || opts.command.length === 0) {
    throw new Error("no command given");
  }
  mkdirSync(opts.logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logPath = join(opts.logDir, `${sanitizeLabel(opts.label)}-${stamp}-${process.pid}.log`);
  const stream = createWriteStream(logPath, { encoding: "utf8" });
  const tracker = createLineTracker(opts.tail);
  const started = Date.now();

  const [cmd, ...args] = opts.command;
  const winScript = !opts.shell && process.platform === "win32" ? findWindowsCommand(cmd) : null;
  const viaCmd = Boolean(winScript && /\.(cmd|bat)$/i.test(winScript));
  const useShell = Boolean(opts.shell) || viaCmd;
  const spawnCmd = viaCmd ? [cmdQuote(winScript), ...args.map(cmdQuote)].join(" ") : useShell ? opts.command.join(" ") : cmd;
  const spawnArgs = useShell ? [] : args;

  const timeoutSec = Number(opts.timeout) > 0 ? Number(opts.timeout) : 0;
  const ownGroup = timeoutSec > 0 && process.platform !== "win32";
  let timedOut = false;

  const result = await new Promise((resolvePromise) => {
    let settled = false;
    let timeoutTimer = null;
    let graceTimer = null;
    let drainTimer = null;
    let child = null;
    let graceDone = false;
    let closedEarly = false;
    let stopping = false;
    let forwardedSignal = null;
    let exitInfo = null;
    const signalHandlers = new Map();
    const finish = (exitCode, signal, errorMessage) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(graceTimer);
      clearTimeout(drainTimer);
      for (const [sig, handler] of signalHandlers) process.removeListener(sig, handler);
      if (ownGroup && stopping) killTree(child.pid, "SIGKILL");
      if (timedOut) {
        exitCode = TIMEOUT_EXIT_CODE;
        signal = null;
      }
      if (errorMessage) {
        const cleaned = tracker.push(`${errorMessage}\n`);
        stream.write(cleaned);
      }
      stream.end(() => {
        resolvePromise({ exitCode, signal });
      });
    };

    child = spawn(spawnCmd, spawnArgs, {
      shell: useShell,
      windowsHide: true,
      stdio: ["inherit", "pipe", "pipe"],
      detached: ownGroup,
    });

    const finishAfterStop = () => {
      if (exitInfo) finish(exitInfo.code ?? (exitInfo.signal ? 1 : 0), exitInfo.signal, null);
      else finish(1, forwardedSignal, null);
    };
    const drainAndFinish = () => {
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finishAfterStop();
      }, PIPE_DRAIN_MS);
    };
    const stopGroup = (signal) => {
      stopping = true;
      killTree(child.pid, signal);
      if (graceTimer) return;
      graceTimer = setTimeout(() => {
        killTree(child.pid, "SIGKILL");
        graceDone = true;
        if (closedEarly) finishAfterStop();
        else drainAndFinish();
      }, KILL_GRACE_MS);
    };
    const onTimeout = () => {
      timedOut = true;
      if (process.platform === "win32") {
        stopping = true;
        killTree(child.pid);
        graceDone = true;
        drainAndFinish();
        return;
      }
      stopGroup("SIGTERM");
    };
    if (timeoutSec > 0) {
      const deadline = Date.now() + timeoutSec * 1000;
      const arm = () => {
        const left = deadline - Date.now();
        timeoutTimer = left > MAX_TIMER_MS ? setTimeout(arm, MAX_TIMER_MS) : setTimeout(onTimeout, Math.max(left, 0));
      };
      arm();
    }
    if (ownGroup && child.pid) {
      for (const sig of FORWARDED_SIGNALS) {
        const handler = () => {
          if (settled) return;
          clearTimeout(timeoutTimer);
          forwardedSignal = forwardedSignal ?? sig;
          stopGroup(sig);
        };
        signalHandlers.set(sig, handler);
        process.on(sig, handler);
      }
    }

    const onData = (buf) => {
      const cleaned = tracker.push(buf.toString("utf8"));
      stream.write(cleaned);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (err) => finish(127, null, `quiet-run: failed to start ${cmd}: ${err.message}`));
    child.on("exit", (code, signal) => {
      exitInfo = { code, signal };
    });
    child.on("close", (code, signal) => {
      exitInfo = { code, signal };
      if (stopping && !graceDone && groupAlive(child.pid)) {
        closedEarly = true;
        return;
      }
      finish(code ?? (signal ? 1 : 0), signal, null);
    });
  });

  const elapsedSec = (Date.now() - started) / 1000;
  const stats = tracker.finish();
  const output = formatSummary({
    exitCode: result.exitCode,
    signal: result.signal,
    label: opts.label,
    elapsedSec,
    stats,
    logPath,
    maxBytes: opts.maxBytes,
    timedOut,
    timeoutSec,
  });
  return {
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut,
    logPath,
    stats,
    output,
  };
}

const USAGE = `Usage: node quiet-run.mjs [options] -- <command> [args...]

Options:
  --tail <n>        Last N lines to print on failure (default ${DEFAULT_TAIL})
  --max-bytes <n>   Max bytes to print on failure (default ${DEFAULT_MAX_BYTES})
  --log-dir <path>  Directory for full logs (default temp quiet-run folder)
  --label <name>    Short label for the summary line
  --shell           Run the command through the system shell
  --timeout <sec>   Stop the command and its child processes after <sec>
                    seconds (fractions allowed); prints TIMEOUT, exits 124`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.command.length === 0) {
    console.log(USAGE);
    process.exit(opts.help ? 0 : 2);
  }
  const res = await runQuiet(opts);
  process.stdout.write(`${res.output}\n`);
  process.exit(res.exitCode);
}

const isEntrypoint = process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`quiet-run: ${err.message}`);
    process.exit(2);
  });
}
