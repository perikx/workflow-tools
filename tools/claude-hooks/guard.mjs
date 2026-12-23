#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEPARATORS = new Set(["&&", "||", ";", "|", "&", "\n", "(", ")"]);
const WRAPPERS = new Set(["sudo", "time", "nice", "nohup", "command", "exec", "builtin", "xargs"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "{", "}", "!"]);
const PM_VALUE_OPTIONS = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "--workspace", "-w"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NOT_PUBLISHING = new Set(["run", "run-script", "exec", "x", "dlx", "install", "i", "add", "view", "info", "help", "why", "ls", "list", "search", "create", "init"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const CD = new Set(["cd", "set-location", "sl", "chdir", "pushd", "push-location"]);
const PS_REMOVE = new Set(["remove-item", "ri", "del", "erase", "rd", "rmdir"]);
const PRISMA_WRITES = [["migrate", "deploy"], ["migrate", "reset"], ["migrate", "dev"], ["migrate", "resolve"], ["db", "push"], ["db", "execute"], ["db", "seed"]];
const MIGRATIONS_ALLOWED = "prisma-migrations";
const LOCAL_DB_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal", "0.0.0.0"]);
const HOME_KEEP = [".ssh", ".aws", ".gnupg", ".config", ".local", ".claude", ".codex", ".gemini", ".vibe", ".agents", ".workflow-tools", ".t3", ".t3/worktrees", ".t3/userdata", "workspace", "desktop", "documents", "downloads", "pictures", "videos", "music", "onedrive", "appdata", "appdata/local", "appdata/roaming"];
const HOME_SEALED = [".ssh", ".aws", ".gnupg", ".t3/userdata"];
const SYSTEM_DIRS = ["/", "/mnt", "/home", "/root", "/usr", "/etc", "/bin", "/sbin", "/lib", "/lib64", "/var", "/opt", "/boot", "/srv", "/proc", "/sys", "/dev"];
const WINDOWS_DIRS = ["windows", "program files", "program files (x86)", "programdata", "users"];

export function tokenize(text) {
  const segments = [];
  let tokens = [];
  let cur = "";
  let has = false;
  let quote = null;
  const pending = [];
  const flush = () => {
    if (has) tokens.push(cur);
    cur = "";
    has = false;
  };
  const endSegment = () => {
    flush();
    if (tokens.length) segments.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) cur += text[++i];
      else cur += c;
      continue;
    }
    if (c === "@" && (text[i + 1] === "'" || text[i + 1] === '"') && /^\r?\n/.test(text.slice(i + 2))) {
      const close = "\n" + text[i + 1] + "@";
      const end = text.indexOf(close, i + 2);
      const stop = end < 0 ? text.length : end + close.length;
      cur += text.slice(i + 2, end < 0 ? text.length : end);
      has = true;
      i = stop - 1;
      continue;
    }
    if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") {
      const m = text.slice(i + 2).match(/^(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z0-9_.-]+))/);
      if (m) {
        flush();
        pending.push({ delim: m[2] ?? m[3] ?? m[4], strip: m[1] === "-" });
        i += 1 + m[0].length;
        continue;
      }
    }
    if (c === "\n" && pending.length) {
      endSegment();
      const owner = segments[segments.length - 1];
      let pos = i + 1;
      for (const doc of pending) {
        const body = [];
        while (pos < text.length) {
          const nl = text.indexOf("\n", pos);
          const line = text.slice(pos, nl < 0 ? text.length : nl).replace(/\r$/, "");
          pos = nl < 0 ? text.length : nl + 1;
          if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delim) break;
          body.push(line);
        }
        if (owner) (owner.heredocs ??= []).push(body.join("\n"));
      }
      pending.length = 0;
      i = pos - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
      continue;
    }
    if (c === "\\" && i + 1 < text.length && text[i + 1] === "\n") {
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flush();
      continue;
    }
    const two = text.slice(i, i + 2);
    if ((c === "&" && (text[i - 1] === ">" || text[i + 1] === ">")) || (c === ">" && text[i + 1] === "&")) {
      cur += c;
      has = true;
      continue;
    }
    if (two === "&&" || two === "||") {
      endSegment();
      i++;
      continue;
    }
    if (SEPARATORS.has(c)) {
      endSegment();
      continue;
    }
    cur += c;
    has = true;
  }
  endSegment();
  return segments;
}

function lower(s) {
  return String(s).toLowerCase();
}

function baseName(token) {
  return lower(token.replace(/\\/g, "/").split("/").pop());
}

function expandVars(raw, env) {
  let s = raw;
  const home = env.HOME_DIR;
  if (s === "~" || s.startsWith("~/") || s.startsWith("~\\")) s = home + s.slice(1);
  s = s.replace(/\$\{(\w+)\}|\$env:(\w+)|\$(\w+)|%(\w+)%/gi, (m, a, b, c, d) => {
    const name = a || b || c || d;
    const v = lookup(env, name);
    if (v !== undefined) return v;
    if (/^(home|userprofile)$/i.test(name)) return home;
    return m;
  });
  return s;
}

function lookup(env, name) {
  for (const vars of [env.vars, env.base]) {
    const key = Object.keys(vars).find((k) => lower(k) === lower(name));
    if (key !== undefined && vars[key] !== "") return vars[key];
  }
  return undefined;
}

function isKnownVar(env, name) {
  return lookup(env, name) !== undefined || env.assigned.has(lower(name));
}

function hasUnresolvedVar(s) {
  return /\$\{?\w|\$env:|%\w+%|\$\(/i.test(s);
}

export function canonical(p, cwd, windows) {
  let s = p.replace(/\\/g, "/");
  let m = s.match(/^\/mnt\/([a-z])(\/.*)?$/i);
  if (m) s = `${m[1]}:${m[2] || "/"}`;
  m = s.match(/^\/([a-z])(\/.*)?$/i);
  if (m && windows) s = `${m[1]}:${m[2] || "/"}`;
  const isWin = /^[a-z]:/i.test(s) || (windows && !s.startsWith("/"));
  let out;
  if (isWin) {
    const base = cwd.replace(/\\/g, "/");
    out = path.win32.resolve(base, s).replace(/\\/g, "/");
    out = lower(out);
  } else {
    out = path.posix.resolve(cwd.replace(/\\/g, "/"), s);
  }
  if (out.length > 1 && out.endsWith("/") && !/^[a-z]:\/$/.test(out)) out = out.slice(0, -1);
  return out;
}

export function dangerousTarget(target, cwd, env, windows, psStyle = false) {
  let t = target.trim();
  if (!t) return null;
  const empty = t.match(/^(?:\$\{?(\w+)\}?|\$env:(\w+)|%(\w+)%)([/\\])(\*|\.\*)?$/i);
  if (empty && !isKnownVar(env, empty[1] || empty[2] || empty[3]) && (empty[5] || empty[4] === "\\" || psStyle)) {
    return `${target} (if the variable is empty, this deletes from the drive root)`;
  }
  t = expandVars(t, env);
  if (hasUnresolvedVar(t)) return null;
  const stripped = t.replace(/[/\\](\*\*?|\.\*|\*\.\*)$/, "");
  if (stripped !== t) t = stripped === "" ? "/" : /^[a-z]:$/i.test(stripped) ? stripped + "/" : stripped;
  if (t === "*" || t === ".*" || t === "**") t = ".";
  const p = canonical(t, cwd, windows);
  const isWin = /^[a-z]:/.test(p);
  const parts = (isWin ? p.slice(3) : p).split("/").filter(Boolean);
  const home = canonical(env.HOME_DIR, env.HOME_DIR, /^[a-z]:/i.test(env.HOME_DIR));
  let rel = p === home || p.startsWith(home + "/") ? p.slice(home.length + 1) : null;
  if (rel === null && isWin) {
    if (parts.length === 0) return `${target} (a drive root)`;
    if (parts.length === 1 && WINDOWS_DIRS.includes(parts[0])) return `${target} (a system folder)`;
    if (parts[0] === "users" && parts.length >= 2) rel = parts.slice(2).join("/");
  } else if (rel === null) {
    if (SYSTEM_DIRS.includes(p)) return `${target} (a system folder)`;
    if (parts[0] === "home" && parts.length >= 2) rel = parts.slice(2).join("/");
    if (parts[0] === "root") rel = parts.slice(1).join("/");
  }
  if (rel === null) return null;
  rel = lower(rel);
  if (rel === "") return `${target} (a home folder)`;
  if (HOME_KEEP.includes(rel)) return `${target} (~/${rel})`;
  for (const sealed of HOME_SEALED) if (rel.startsWith(sealed + "/")) return `${target} (inside ~/${sealed})`;
  if (/^\.claude[^/]*\/projects$/.test(rel) || rel === ".codex/sessions") return `${target} (agent transcripts)`;
  return null;
}

function git(cwd, args) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch {
    return null;
  }
}

export const gitInfo = {
  currentBranch: (cwd) => git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
  isBranch: (cwd, name) => Boolean(git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]) || git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`])),
  remoteHead: (cwd, remote) => {
    const ref = git(cwd, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]);
    return ref ? ref.slice(remote.length + 1) : null;
  },
};

function checkPush(args, cwd, switched) {
  let force = false;
  let del = false;
  let all = false;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const name = a.split("=")[0];
      if (name === "--force" || name === "--force-with-lease" || name === "--force-if-includes") force = true;
      else if (name === "--delete") del = true;
      else if (name === "--all" || name === "--mirror" || name === "--branches") all = true;
      else if (["--repo", "--receive-pack", "--exec", "--push-option", "--signed"].includes(name) && !a.includes("=")) i++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      const letters = a.slice(1);
      if (letters.includes("f")) force = true;
      if (letters.includes("d")) del = true;
      if (letters === "o") i++;
      continue;
    }
    positional.push(a);
  }
  const remote = positional[0] || "origin";
  const refspecs = positional.slice(1);
  if (!force && !del && !refspecs.some((r) => r.startsWith("+") || r.startsWith(":"))) return null;
  const protectedBranches = new Set(["main", "master"]);
  const head = gitInfo.remoteHead(cwd, remote);
  if (head) protectedBranches.add(head);
  const current = switched ?? gitInfo.currentBranch(cwd);
  const targets = [];
  if (refspecs.length === 0) {
    if (all) return `git push ${force ? "--force " : ""}--all/--mirror rewrites every branch`;
    if (current) targets.push({ name: current, force, del });
  }
  for (const spec of refspecs) {
    let s = spec;
    let f = force;
    if (s.startsWith("+")) {
      f = true;
      s = s.slice(1);
    }
    let dst;
    let d = del;
    if (s.startsWith(":")) {
      d = true;
      dst = s.slice(1);
    } else if (s.includes(":")) {
      dst = s.split(":")[1];
    } else {
      dst = s;
    }
    if (dst === "HEAD" || dst === "@" || dst === "$" || hasUnresolvedVar(dst) || dst.includes("`")) dst = current || dst;
    dst = dst.replace(/^refs\/heads\//, "");
    targets.push({ name: dst, force: f, del: d });
  }
  for (const t of targets) {
    if (!protectedBranches.has(t.name)) continue;
    if (t.del) return `git push deletes the default branch "${t.name}"`;
    if (t.force) return `git push --force rewrites the default branch "${t.name}"`;
  }
  return null;
}

function checkRemove(cmd, args, cwd, env, windows, psStyle) {
  let recursive = false;
  const targets = [];
  if (psStyle) {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      const la = lower(a);
      if (/^-r(e(c(u(r(s(e)?)?)?)?)?)?$/.test(la) || la === "/s") {
        recursive = true;
        continue;
      }
      if (/^-(path|literalpath|lp|pspath)$/.test(la)) {
        if (i + 1 < args.length) targets.push(...args[++i].split(","));
        continue;
      }
      if (/^-(path|literalpath):/.test(la)) {
        targets.push(a.slice(a.indexOf(":") + 1));
        continue;
      }
      if (la.startsWith("-") || (la.startsWith("/") && la.length === 2)) continue;
      targets.push(...a.split(","));
    }
  } else {
    let opts = true;
    for (const a of args) {
      if (opts && a === "--") {
        opts = false;
        continue;
      }
      if (opts && a.startsWith("--")) {
        if (a === "--recursive") recursive = true;
        continue;
      }
      if (opts && a.startsWith("-") && a.length > 1) {
        if (/[rR]/.test(a.slice(1))) recursive = true;
        continue;
      }
      targets.push(a);
    }
  }
  if (!recursive) return null;
  for (const t of targets) {
    const why = dangerousTarget(t, cwd, env, windows, psStyle);
    if (why) return `recursive delete of ${why}`;
  }
  return null;
}

function dotenv(cwd) {
  const out = {};
  for (const file of [path.join(cwd, ".env"), path.join(cwd, "prisma", ".env")]) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?(DIRECT_URL|DATABASE_URL)\s*=\s*(.*)$/);
      if (m && out[m[1]] === undefined) out[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return out;
}

export function allowedActions(home = homedir()) {
  try {
    const lines = readFileSync(path.join(home, ".workflow-tools", "guard-allow"), "utf8").split(/\r?\n/);
    return new Set(lines.map((line) => line.trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

function isMigration([group, action], args) {
  if (group === "migrate") return action === "deploy" || action === "resolve";
  if (action !== "execute") return false;
  const at = args.findIndex((a) => a === "--file" || a.startsWith("--file="));
  const file = at < 0 ? "" : args[at].includes("=") ? args[at].split("=").slice(1).join("=") : args[at + 1] || "";
  return !file.includes("..") && /(^|[\\/])prisma[\\/]migrations[\\/][^\\/]+[\\/]migration\.sql$/.test(file);
}

function checkPrisma(args, env, segmentVars, cwd, ctx) {
  const words = args.filter((a) => !a.startsWith("-"));
  const hit = PRISMA_WRITES.find(([a, b]) => words[0] === a && words[1] === b);
  if (!hit) return null;
  if (ctx.allowed?.has(MIGRATIONS_ALLOWED) && isMigration(hit, args)) return null;
  const urls = [];
  const urlFlag = args.findIndex((a) => a === "--url" || a.startsWith("--url="));
  if (urlFlag >= 0) urls.push(args[urlFlag].includes("=") ? args[urlFlag].split("=").slice(1).join("=") : args[urlFlag + 1] || "");
  const fromFile = dotenv(cwd);
  for (const name of ["DIRECT_URL", "DATABASE_URL"]) {
    const v = segmentVars[name] ?? lookup({ vars: env.vars, base: ctx.remote ? {} : env.base }, name) ?? fromFile[name];
    if (v !== undefined) urls.push(v);
  }
  if (urls.length ? urls.every(isLocalDb) : !ctx.remote && !ctx.redirected && !env.sourced && !args.some((a) => /^--(schema|config)\b/.test(a))) return null;
  return `prisma ${hit.join(" ")} where DIRECT_URL or DATABASE_URL (from the command or .env) is not a local database`;
}

function checkPublish(cmd, args) {
  if (!PACKAGE_MANAGERS.has(cmd)) return null;
  const words = args.filter((a) => !a.startsWith("-"));
  if (!words.length || NOT_PUBLISHING.has(words[0])) return null;
  const verb = words.find((w) => w === "publish" || (cmd === "npm" && w === "unpublish"));
  if (!verb) return null;
  if (args.some((a) => a === "--dry-run" || /^--dry-run=(true|1)$/i.test(a))) return null;
  return `${cmd} ${verb} publishes a package (use --dry-run to test it)`;
}

function checkVercel(args) {
  const words = args.filter((a) => !a.startsWith("-"));
  const sub = words[0];
  if (sub === "promote" || sub === "rollback") return `vercel ${sub} changes the production deployment`;
  if (sub !== undefined && sub !== "deploy" && sub !== "redeploy" && !/[/.]/.test(sub)) return null;
  const target = args.findIndex((a) => a === "--target" || a.startsWith("--target="));
  const value = target < 0 ? null : args[target].includes("=") ? args[target].split("=")[1] : args[target + 1];
  if (args.includes("--prod") || value === "production") return "vercel deploys to production";
  return null;
}

function isLocalDb(url) {
  const m = String(url).match(/^[a-z+]+:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?]+)/i);
  if (!m) return /^file:/i.test(url);
  return LOCAL_DB_HOSTS.has(lower(m[1]));
}

function stripWrappers(tokens, segmentVars, env, ctx) {
  let t = tokens.slice();
  for (;;) {
    if (!t.length) return t;
    const m = t[0].match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s);
    if (m) {
      segmentVars[m[1]] = expandVars(m[2], { ...env, vars: { ...env.vars, ...segmentVars } });
      t = t.slice(1);
      continue;
    }
    if (KEYWORDS.has(t[0])) {
      t = t.slice(1);
      continue;
    }
    const b = baseName(t[0]);
    if (b === "env") {
      t = t.slice(1);
      while (t.length && t[0].startsWith("-")) t = t.slice(1);
      continue;
    }
    if (WRAPPERS.has(b)) {
      t = t.slice(1);
      while (t.length && t[0].startsWith("-")) t = t.slice(1);
      continue;
    }
    if (b === "timeout") {
      t = t.slice(1);
      while (t.length && t[0].startsWith("-")) t = t.slice(["-k", "-s", "--kill-after", "--signal"].includes(t[0]) ? 2 : 1);
      t = t.slice(1);
      continue;
    }
    if (b === "npx" || b === "bunx") {
      t = t.slice(1);
      while (t.length && t[0].startsWith("-")) t = t.slice(1);
      continue;
    }
    if (b === "pnpm" || b === "npm" || b === "yarn") {
      let j = 1;
      while (j < t.length && t[j].startsWith("-")) {
        if (PM_VALUE_OPTIONS.has(t[j]) || /^--(filter|dir|prefix|workspace)=/.test(t[j])) ctx.redirected = true;
        j += PM_VALUE_OPTIONS.has(t[j]) ? 2 : 1;
      }
      if (["exec", "dlx", "x"].includes(t[j])) {
        t = t.slice(j + 1);
        while (t.length && t[0].startsWith("-")) t = t.slice(1);
        continue;
      }
      if (j > 1 && t[j] !== undefined) return [t[0], ...t.slice(j)];
      if ((b === "pnpm" || b === "yarn") && t[1] === "prisma") {
        t = t.slice(1);
        continue;
      }
    }
    return t;
  }
}

export function checkCommand(command, opts) {
  const env = { HOME_DIR: opts.home ?? homedir(), vars: { ...(opts.vars ?? {}) }, base: { ...(opts.baseVars ?? {}) }, assigned: new Set(), allowed: opts.allowed };
  const windows = opts.windows ?? process.platform === "win32";
  return walk(command, opts.cwd, env, windows, opts.powershell === true, 0, false);
}

function shellJoin(tokens) {
  return tokens.map((t) => (/^[\w@%+=:,./~$-]+$/.test(t) ? t : `'${t.replace(/'/g, "'\\''")}'`)).join(" ");
}

const SSH_VALUE = new Set("BbcDEeFIiJLlmOoPpQRSWw".split(""));

function sshCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") return { host: args[i + 1], rest: args.slice(i + 2) };
    if (a.startsWith("-") && a.length > 1) {
      if (SSH_VALUE.has(a[a.length - 1]) && !/^-[A-Za-z]*[A-Za-z]=/.test(a)) i++;
      continue;
    }
    return { host: a, rest: args.slice(i + 1) };
  }
  return null;
}

function wslCommand(args) {
  if (!args.length) return { tokens: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-e" || a === "--exec") return { tokens: args.slice(i + 1), exec: true };
    if (a === "--") return { tokens: args.slice(i + 1), exec: false };
    if (["-d", "--distribution", "-u", "--user", "--cd", "--shell-type"].includes(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-")) return null;
    return { tokens: args.slice(i), exec: false };
  }
  return null;
}

function walk(command, startCwd, env, windows, psTool, depth, remote) {
  if (depth > 4) return null;
  let cwd = startCwd;
  let switched = null;
  for (const raw of tokenize(command)) {
    const segmentVars = {};
    if (/^\$env:\w+(=|$)/i.test(raw[0])) {
      const m = raw.join(" ").match(/^\$env:(\w+)\s*=\s*(.*)$/is);
      if (m) env.vars[m[1]] = expandVars(m[2].trim(), env);
      continue;
    }
    const psAssign = raw[0].match(/^\$(\w+)(=.*)?$/);
    if (psAssign && (psAssign[2] !== undefined || raw[1] === "=" || raw[1]?.startsWith("="))) {
      env.assigned.add(lower(psAssign[1]));
      const value = [psAssign[2]?.slice(1), ...raw.slice(1)].filter(Boolean).join(" ").replace(/^=\s*/, "");
      if (value && !/\s/.test(value)) env.vars[psAssign[1]] = expandVars(value, env);
      continue;
    }
    if ((raw[0] === "for" || raw[0] === "select") && raw[2] === "in") env.assigned.add(lower(raw[1]));
    if (raw[0] === "export") {
      for (const a of raw.slice(1)) {
        const m = a.match(/^(\w+)=(.*)$/s);
        if (m) env.vars[m[1]] = m[2];
      }
      continue;
    }
    const ctx = { remote, redirected: false, allowed: env.allowed };
    const tokens = stripWrappers(raw, segmentVars, env, ctx);
    if (!tokens.length) {
      Object.assign(env.vars, segmentVars);
      for (const k of Object.keys(segmentVars)) env.assigned.add(lower(k));
      continue;
    }
    const cmd = baseName(tokens[0]).replace(/\.exe$/, "").replace(/(.)@[^@]*$/, "$1");
    const args = tokens.slice(1);
    if (cmd === "source" || cmd === "." || (cmd === "set" && args[0] === "-a")) {
      env.sourced = true;
      continue;
    }
    if (cmd === "dotenv" || cmd === "dotenv-cli") {
      env.sourced = true;
      const dash = args.indexOf("--");
      if (dash >= 0) {
        const r = walk(shellJoin(args.slice(dash + 1)), cwd, env, windows, false, depth + 1, remote);
        if (r) return r;
      }
      continue;
    }
    if (CD.has(cmd)) {
      const dest = args.filter((a) => !a.startsWith("-"))[0];
      if (dest) {
        const expanded = expandVars(dest, env);
        if (!hasUnresolvedVar(expanded)) cwd = canonical(expanded, cwd, windows);
      }
      continue;
    }
    if (SHELLS.has(cmd)) {
      const ci = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
      if (ci >= 0 && args[ci + 1] !== undefined) {
        const r = walk(args[ci + 1], cwd, env, windows, false, depth + 1, remote);
        if (r) return r;
      } else if (!args.some((a) => !a.startsWith("-"))) {
        for (const body of raw.heredocs ?? []) {
          const r = walk(body, cwd, env, windows, false, depth + 1, remote);
          if (r) return r;
        }
      }
      continue;
    }
    if (POWERSHELLS.has(cmd)) {
      const ci = args.findIndex((a) => /^-(c|command)$/i.test(a));
      if (ci >= 0 && args[ci + 1] !== "-") {
        const r = walk(args.slice(ci + 1).join(" "), cwd, env, windows, true, depth + 1, remote);
        if (r) return r;
      } else {
        for (const body of raw.heredocs ?? []) {
          const r = walk(body, cwd, env, windows, true, depth + 1, remote);
          if (r) return r;
        }
      }
      continue;
    }
    if (cmd === "wsl" || cmd === "ssh") {
      const inner = cmd === "wsl" ? wslCommand(args) : sshCommand(args);
      if (inner) {
        const line = cmd === "wsl" ? shellJoin(inner.tokens) : inner.rest.join(" ");
        const bodies = !line || /^(bash|sh|zsh)( -[a-z]*s[a-z]*)?$/.test(line) ? raw.heredocs ?? [] : [];
        for (const body of line ? [line, ...bodies] : bodies) {
          const r = cmd === "wsl" ? walk(body, cwd, env, windows, false, depth + 1, true) : walk(body, "/", env, false, false, depth + 1, true);
          if (r) return r;
        }
      }
      continue;
    }
    if (cmd === "cmd" && args[0] && /^\/[ck]$/i.test(args[0])) {
      const r = walk(args.slice(1).join(" "), cwd, env, true, false, depth + 1, remote);
      if (r) return r;
      continue;
    }
    let reason = null;
    if (cmd === "git") {
      let i = 0;
      let gcwd = cwd;
      while (i < args.length && args[i].startsWith("-")) {
        if (args[i] === "-C" && args[i + 1]) {
          gcwd = canonical(expandVars(args[i + 1], env), gcwd, windows);
          i += 2;
        } else if (args[i] === "-c" && args[i + 1]) i += 2;
        else i++;
      }
      const sub = args[i];
      const segEnv = { ...env, vars: { ...env.vars, ...segmentVars } };
      const rest = args.slice(i + 1).map((a) => expandVars(a, segEnv));
      if (sub === "push") reason = checkPush(rest, gcwd, gcwd === cwd ? switched : null);
      if ((sub === "switch" || sub === "checkout") && !rest.includes("--")) {
        const flag = rest.findIndex((a) => /^-[bBcC]$|^--(create|force-create|orphan)$/.test(a));
        const name = flag >= 0 ? rest[flag + 1] : rest.find((a) => !a.startsWith("-"));
        const plain = name?.replace(/^origin\//, "");
        if (name === "-" || (!name && rest.includes("-"))) switched = null;
        else if (name && (flag >= 0 || sub === "switch" || gitInfo.isBranch(gcwd, plain))) switched = plain;
      }
    } else if (cmd === "rm") {
      reason = checkRemove(cmd, args, cwd, env, windows, psTool);
    } else if (PS_REMOVE.has(cmd)) {
      reason = checkRemove(cmd, args, cwd, env, windows, true);
    } else if (cmd === "prisma") {
      reason = checkPrisma(args, env, segmentVars, cwd, ctx);
    } else if (cmd === "vercel") {
      reason = checkVercel(args);
    } else if (cmd === "npm" || cmd === "pnpm" || cmd === "yarn" || cmd === "bun") {
      reason = checkPublish(cmd, args);
    }
    if (reason) return reason;
  }
  return null;
}

export function message(reason) {
  return [
    `Blocked by the workflow-tools guard: ${reason}.`,
    "This is a one-way door in AGENTS.md. Do not work around it with another command.",
    "If the user asked for exactly this, stop and ask them to run it themselves. Otherwise use a safer command: push to a feature branch, deploy a preview, delete only a path inside the project or a temp folder, point the database URL at a local test database, or publish with --dry-run.",
  ].join("\n");
}

async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

export function guardsOff() {
  return process.env.AGENT_GUARDS_OFF === "1";
}

export function isEntry(argv1, url) {
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

async function main() {
  if (guardsOff()) return 0;
  const input = JSON.parse((await readStdin()) || "{}");
  const tool = input.tool_name;
  if (tool !== "Bash" && tool !== "PowerShell") return 0;
  const command = input.tool_input?.command;
  if (typeof command !== "string" || !command.trim()) return 0;
  const reason = checkCommand(command, { cwd: input.cwd || process.cwd(), powershell: tool === "PowerShell", baseVars: process.env, allowed: allowedActions() });
  if (!reason) return 0;
  process.stderr.write(message(reason) + "\n");
  return 2;
}

if (process.argv[1] && isEntry(process.argv[1], import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    () => process.exit(0),
  );
}
