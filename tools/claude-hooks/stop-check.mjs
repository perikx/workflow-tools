#!/usr/bin/env node
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guardsOff, isEntry, tokenize } from "./guard.mjs";

const QUIET_RUN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "quiet-run", "quiet-run.mjs").replace(/\\/g, "/");

export const MAX_BLOCKS = 3;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const CODE_EXT = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".py", ".ps1", ".psm1", ".sh", ".bash", ".go", ".rs", ".java", ".kt", ".cs", ".rb", ".php", ".vue", ".svelte", ".sql", ".prisma", ".c", ".cc", ".cpp", ".h", ".hpp", ".swift", ".lua"]);
const SCRIPT = /^(test|tests|lint|typecheck|type-check|check|verify|ci|build|abnahme|e2e)([:._-][\w:.-]*)?$/;
const TOOLS = new Set(["vitest", "jest", "mocha", "ava", "pytest", "tox", "nox", "mypy", "pyright", "ruff", "tsc", "tsrs", "eslint", "oxlint", "biome", "knip", "shellcheck", "invoke-pester"]);
const PM = new Set(["npm", "pnpm", "yarn", "bun"]);
const PM_VALUE = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "--workspace", "-w", "--cwd"]);
const WRAP = new Set(["npx", "bunx", "time", "nice", "nohup", "sudo", "env", "command", "exec", "if", "then", "else", "elif", "do", "while", "until", "{", "}", "!"]);
const FIRST_ARG = {
  cargo: /^(test|check|clippy|build|nextest)$/,
  go: /^(test|vet|build)$/,
  dotnet: /^(test|build)$/,
  make: /^(test|check|lint|ci)$/,
  gradle: /^(test|check|build)$/,
  gradlew: /^(test|check|build)$/,
  turbo: /^(test|lint|typecheck|check|build)$/,
  playwright: /^test$/,
};
const UV_VALUE = new Set(["--with", "--python", "-p", "--project", "--directory", "--package", "--extra", "--group", "--from"]);
const SCRIPT_FILE = /(^|[-_.])(test|tests|check|lint|gate|ci|verify|typecheck|ruff|abnahme)([-_.]|$)/;
const RUNNERS = new Set(["bash", "sh", "zsh", "pwsh", "powershell", "ssh", "wsl", "source", "."]);
const NOT_A_RUN = /^(--version|-v|-V|--help|-h)$/;

const base = (t) => t.replace(/\\/g, "/").split("/").pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, "").replace(/(.)@[^@]*$/, "$1");

function stripPrefix(tokens) {
  let t = tokens;
  for (;;) {
    if (!t.length) return t;
    if (/^[A-Za-z_]\w*=/.test(t[0]) || WRAP.has(base(t[0]))) {
      t = t.slice(1);
      while (t.length && t[0].startsWith("-")) t = t.slice(/^-[uCSn]$|^--(unset|chdir|adjustment)$/.test(t[0]) ? 2 : 1);
      continue;
    }
    if (base(t[0]) === "flock") {
      let i = 1;
      while (i < t.length && t[i].startsWith("-")) i += /^-[wE]$|^--(timeout|wait|conflict-exit-code)$/.test(t[i]) ? 2 : 1;
      t = t.slice(i + 1);
      continue;
    }
    if (base(t[0]) === "timeout") {
      let i = 1;
      while (i < t.length && t[i].startsWith("-")) i += /^-[ks]$/.test(t[i]) ? 2 : 1;
      t = t.slice(i + 1);
      continue;
    }
    if (base(t[0]) === "wsl") {
      let i = 1;
      while (i < t.length && t[i].startsWith("-")) i += /^(-d|--distribution|-u|--user|--cd)$/.test(t[i]) ? 2 : 1;
      t = t.slice(i);
      continue;
    }
    if (PM.has(base(t[0]))) {
      let i = 1;
      while (i < t.length && t[i].startsWith("-")) i += PM_VALUE.has(t[i]) ? 2 : 1;
      if (["exec", "dlx", "x"].includes(t[i])) {
        t = t.slice(i + 1);
        continue;
      }
    }
    const runner = /^python[\d.]*$|^py$/.test(base(t[0])) && t[1] === "-m" ? t.slice(2) : t;
    if (["uv", "poetry", "pipx", "pdm", "hatch"].includes(base(runner[0] ?? "")) && runner[1] === "run") {
      let i = 2;
      while (i < runner.length && runner[i].startsWith("-")) i += UV_VALUE.has(runner[i]) ? 2 : 1;
      t = runner.slice(i);
      continue;
    }
    if (base(t[0]) === "uvx") {
      t = t.slice(1);
      while (t.length && t[0].startsWith("-")) t = t.slice(UV_VALUE.has(t[0]) ? 2 : 1);
      continue;
    }
    const compose = base(t[0]) === "docker-compose" ? 1 : ["docker", "podman"].includes(base(t[0])) && t[1] === "compose" ? 2 : 0;
    if (compose) {
      let i = compose;
      while (i < t.length && t[i].startsWith("-")) i += COMPOSE_GLOBAL_VALUE.has(t[i]) ? 2 : 1;
      if (!["run", "exec"].includes(t[i])) return t;
      i++;
      while (i < t.length && t[i].startsWith("-")) i += COMPOSE_RUN_VALUE.has(t[i]) ? 2 : 1;
      t = t.slice(i + 1);
      continue;
    }
    if (["docker", "podman"].includes(base(t[0])) && ["run", "exec"].includes(t[1])) {
      const sh = t.findIndex((a, i) => i > 1 && ["bash", "sh"].includes(base(a)));
      t = sh > 0 ? t.slice(sh) : [];
      continue;
    }
    return t;
  }
}

const COMPOSE_GLOBAL_VALUE = new Set(["-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory"]);
const COMPOSE_RUN_VALUE = new Set(["-e", "--env", "-w", "--workdir", "-u", "--user", "--name", "-p", "--publish", "-v", "--volume", "--entrypoint", "-l", "--label", "--index"]);
const IGNORED_RESULT = /(?:[^;&|\n]|[0-9]?>&[0-9]?|&>|&&|\|(?!\|))*\|\|\s*(?:true|:|exit\s+0)(?=\s|;|$|\))/g;

function segmentIsCheck(raw, depth) {
  const t = stripPrefix(raw);
  if (!t.length) return false;
  const cmd = base(t[0]);
  const args = t.slice(1);
  if (args.length === 1 && NOT_A_RUN.test(args[0]) && !(cmd === "pytest" && args[0] === "-v")) return false;
  const inner = (text) => depth < 3 && isCheck(text, depth + 1);
  if (["bash", "sh", "zsh", "dash"].includes(cmd)) {
    const ci = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
    if (ci >= 0) return inner(args[ci + 1] ?? "");
    const file = args.find((a) => !a.startsWith("-"));
    return !!file && /\.(sh|bash)$/.test(file) && SCRIPT_FILE.test(base(file).replace(/\.\w+$/, ""));
  }
  if (cmd === "pwsh" || cmd === "powershell") {
    const fi = args.findIndex((a) => /^-file$/i.test(a));
    if (fi >= 0) return SCRIPT_FILE.test(base(args[fi + 1] ?? "").replace(/\.ps1$/i, ""));
    const ci = args.findIndex((a) => /^-(c|command)$/i.test(a));
    return ci >= 0 && inner(args.slice(ci + 1).join(" "));
  }
  if (cmd === "ssh") {
    let i = 0;
    while (i < args.length && args[i].startsWith("-")) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i]) ? 2 : 1;
    return inner(args.slice(i + 1).join(" "));
  }
  if (cmd === "surface-lauf") return inner(args.join(" "));
  if (TOOLS.has(cmd)) return true;
  if (cmd === "prettier") return args.includes("--check");
  if (FIRST_ARG[cmd]) return FIRST_ARG[cmd].test(args.find((a) => !a.startsWith("-")) ?? "");
  if (cmd === "mvn") return args.some((a) => /^(test|verify)$/.test(a));
  if (PM.has(cmd)) {
    let i = 0;
    while (i < args.length && args[i].startsWith("-")) i += PM_VALUE.has(args[i]) ? 2 : 1;
    if (args[i] === "run" || args[i] === "run-script") i++;
    if (cmd === "yarn" && args[i] === "workspace") i += 2;
    return SCRIPT.test(args[i] ?? "") || (cmd !== "npm" && inner(args.slice(i).join(" ")));
  }
  if (/^python[\d.]*$|^py$/.test(cmd)) {
    const mi = args.indexOf("-m");
    if (mi >= 0) return /^(unittest|pytest|mypy|ruff|py_compile|compileall)$/.test(args[mi + 1] ?? "");
    const file = args.find((a) => !a.startsWith("-"));
    return !!file && /^(test_.*|.*_test)\.py$/.test(base(file));
  }
  if (cmd === "node" || cmd === "deno" || cmd === "tsx") {
    const fi = args.findIndex((a) => !a.startsWith("-"));
    const flags = fi < 0 ? args : args.slice(0, fi);
    if (flags.some((a) => a === "--test" || a === "--check" || a === "-c")) return true;
    if (fi < 0) return false;
    if (cmd === "deno" && /^(test|check|lint)$/.test(args[fi])) return true;
    const file = base(args[fi]);
    if (file === "quiet-run.mjs") {
      const sep = args.indexOf("--");
      return sep >= 0 && inner(args.slice(sep + 1).join(" "));
    }
    if (TOOLS.has(file.replace(/\.[cm]?js$/, "")) || /node_modules\/(vitest|jest|mocha|typescript|eslint|@playwright\/test)\//.test(args[fi].replace(/\\/g, "/"))) return true;
    return /\.test\.[cm]?[jt]s$|^(test|check|lint|verify|ci)[\w.-]*\.[cm]?[jt]s$/.test(file);
  }
  if (/\.(sh|ps1)$/i.test(t[0]) && SCRIPT_FILE.test(base(t[0]).replace(/\.\w+$/, ""))) return true;
  return false;
}

export function isCheck(command, depth = 0) {
  if (typeof command !== "string" || !command.trim()) return false;
  command = command.replace(IGNORED_RESULT, " ");
  if (/\bParser\]::ParseFile\b/i.test(command)) return true;
  let segments;
  try {
    segments = tokenize(command);
  } catch {
    return false;
  }
  if (segments.some((seg) => segmentIsCheck(seg, depth))) return true;
  const runsScript = segments.some((seg) => RUNNERS.has(base(stripPrefix(seg)[0] ?? "")));
  return runsScript && depth < 3 && segments.some((seg) => (seg.heredocs ?? []).some((body) => isCheck(body, depth + 1)));
}

function findRepoRoot(file) {
  let dir = path.dirname(file);
  for (let i = 0; i < 40; i++) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

function isTemp(file) {
  const norm = file.replace(/\\/g, "/").toLowerCase();
  const roots = [tmpdir(), process.env.TEMP, process.env.TMP, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Temp"), "/tmp"]
    .filter(Boolean)
    .map((r) => r.replace(/\\/g, "/").toLowerCase().replace(/\/$/, ""));
  return roots.some((r) => norm === r || norm.startsWith(r + "/")) || /\/scratch(pad)?\//.test(norm);
}

export function isCodeFile(file, { repoRoot = findRepoRoot } = {}) {
  if (typeof file !== "string" || !file) return false;
  if (!CODE_EXT.has(path.extname(file).toLowerCase())) return false;
  if (isTemp(file)) return false;
  return repoRoot(file) !== null;
}

export function isUserTurn(entry) {
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary || entry.isSidechain) return false;
  if (entry.origin?.kind && entry.origin.kind !== "user") return false;
  const content = entry.message?.content;
  if (typeof content === "string") return !content.startsWith("Stop hook feedback");
  return Array.isArray(content) && content.some((b) => (b?.type === "text" && !String(b.text ?? "").startsWith("Stop hook feedback")) || b?.type === "image");
}

export function analyze(lines, opts = {}) {
  let uses = [];
  let turn = "start";
  const results = new Map();
  let lineNo = 0;
  for (const line of lines) {
    lineNo++;
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"') && !line.includes('"user"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.isSidechain) continue;
    if (isUserTurn(entry)) {
      uses = [];
      turn = entry.uuid ?? `line-${lineNo}`;
      continue;
    }
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    if (entry.type === "assistant") {
      for (const b of content) if (b?.type === "tool_use") uses.push(b);
    } else if (entry.type === "user") {
      for (const b of content) if (b?.type === "tool_result") results.set(b.tool_use_id, b);
    }
  }
  let lastEdit = -1;
  const changed = [];
  uses.forEach((u, i) => {
    if (!EDIT_TOOLS.has(u.name)) return;
    const file = u.input?.file_path ?? u.input?.notebook_path;
    const result = results.get(u.id);
    if (result?.is_error) return;
    if (!isCodeFile(file, opts)) return;
    lastEdit = i;
    changed.push({ index: i, file, id: u.id });
  });
  if (lastEdit < 0) return { needsCheck: false, turn };
  for (let i = lastEdit + 1; i < uses.length; i++) {
    const u = uses[i];
    if (!SHELL_TOOLS.has(u.name) || !isCheck(u.input?.command)) continue;
    const result = results.get(u.id);
    if (result && !result.is_error) return { needsCheck: false, turn };
  }
  const files = [...new Set(changed.filter((c) => c.index > lastCheckBefore(uses, results, lastEdit)).map((c) => c.file))];
  return { needsCheck: true, files, turn };
}

function lastCheckBefore(uses, results, end) {
  for (let i = end; i >= 0; i--) {
    const u = uses[i];
    if (SHELL_TOOLS.has(u.name) && isCheck(u.input?.command) && !results.get(u.id)?.is_error) return i;
  }
  return -1;
}

export function declaredNoCheck(message) {
  return typeof message === "string" && /^\s*[*_>-]*\s*No check:\s*\S/im.test(message);
}

function counterFile(sessionId) {
  const dir = path.join(tmpdir(), "workflow-tools-stop-check");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${String(sessionId).replace(/[^\w-]/g, "_")}.json`);
}

export const TAIL_BYTES = 16 * 1024 * 1024;

export function readTail(file, bytes = TAIL_BYTES) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    return start > 0 ? lines.slice(1) : lines;
  } finally {
    closeSync(fd);
  }
}

export function decide(input, readLines = readTail, state = { counterFile }) {
  if (guardsOff()) return { code: 0 };
  if (declaredNoCheck(input.last_assistant_message)) return { code: 0 };
  if (!input.transcript_path || !existsSync(input.transcript_path)) return { code: 0 };
  const result = analyze(readLines(input.transcript_path));
  if (!result.needsCheck) return { code: 0 };
  const file = state.counterFile(input.session_id ?? "unknown");
  let count = 0;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved.turn === result.turn || input.stop_hook_active === true) count = saved.count;
  } catch {}
  if (count >= MAX_BLOCKS) {
    return { code: 0, stdout: JSON.stringify({ systemMessage: `Stop check: code changed without a passing check after ${MAX_BLOCKS} reminders. Run the checks before you merge.` }) };
  }
  writeFileSync(file, JSON.stringify({ turn: result.turn, count: count + 1 }));
  const shown = result.files.slice(0, 5).join(", ") + (result.files.length > 5 ? ` and ${result.files.length - 5} more` : "");
  return {
    code: 2,
    stdout: "Checks missing",
    stderr: [
      `Stop check (${count + 1} of ${MAX_BLOCKS}): you changed code and no check passed after the change: ${shown}.`,
      `Run the affected tests, lint or one typecheck through quiet-run: node ${QUIET_RUN} --label <name> -- <command>.`,
      "If a check fails, fix the code, not the test. If no check applies (for example a one-off script), write a line \"No check: <reason>\" in your final message.",
    ].join("\n"),
  };
}

async function main() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  const out = decide(JSON.parse(data || "{}"));
  if (out.stdout) process.stdout.write(out.stdout + "\n");
  if (out.stderr) process.stderr.write(out.stderr + "\n");
  return out.code;
}

if (process.argv[1] && isEntry(process.argv[1], import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    () => process.exit(0),
  );
}
