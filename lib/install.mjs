import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { isWin, normalize, samePath, posix, sha256, hashBytes, lstatOrNull, linkTarget, writeAtomic, renameRetry, makeDirLink, removeLink, decodeText } from "./fsutil.mjs";
import * as claudeSettings from "./claude-settings.mjs";

export const CLIS = ["claude", "codex", "gemini", "opencode", "vibe"];
const FILES = { claude: "CLAUDE.md", codex: "AGENTS.md", gemini: "GEMINI.md", opencode: "AGENTS.md", vibe: "AGENTS.md" };
export const BEGIN = "<!-- workflow-tools:begin -->";
export const END = "<!-- workflow-tools:end -->";
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const USAGE = `Usage: node install.mjs [options]

Without --apply, the installer only shows what it would change.

  --apply            Make the changes.
  --check            Change nothing. Exit 0 when installed and current, 1 on drift, 2 on invalid input.
  --uninstall        Remove what workflow-tools installed. Combine with --apply.
  --cli <list>       Only these CLIs, comma-separated: ${CLIS.join(", ")}.
  --local <dir>      Folder with your private layer. Kept for later runs. Default: <repo>/local.
  --no-local         Forget the folder from --local and use <repo>/local again.
  --hooks            Also install the Claude Code hooks and deny list. Kept for later runs.
  --no-hooks         Remove the Claude Code hooks and deny list.
  --external         Also fetch and link the skills from third-party.json. Kept for later runs.
  --no-external      Remove the third-party skills.
  --force            Replace an instruction block that was edited by hand (a backup is kept), and
                     remove hooks left by a run that stopped when workflow-tools cannot tell them apart.
  --help             Show this text.
`;

export function parseArgs(argv) {
  const opts = { apply: false, check: false, uninstall: false, force: false, help: false, clis: null, local: null, noLocal: false, hooks: null, external: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
      return v;
    };
    if (a === "--apply") opts.apply = true;
    else if (a === "--check") opts.check = true;
    else if (a === "--uninstall") opts.uninstall = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--hooks") opts.hooks = true;
    else if (a === "--no-hooks") opts.hooks = false;
    else if (a === "--external") opts.external = true;
    else if (a === "--no-external") opts.external = false;
    else if (a === "--local") opts.local = value();
    else if (a === "--no-local") opts.noLocal = true;
    else if (a === "--cli") {
      opts.clis = value().split(",").map((s) => s.trim()).filter(Boolean);
      const bad = opts.clis.filter((c) => !CLIS.includes(c));
      if (bad.length) throw new UsageError(`unknown CLI: ${bad.join(", ")}. Known: ${CLIS.join(", ")}`);
    } else throw new UsageError(`unknown option: ${a}`);
  }
  if (opts.check && opts.apply) throw new UsageError("--check and --apply cannot be used together");
  if (opts.check && opts.uninstall) throw new UsageError("--check and --uninstall cannot be used together");
  if (opts.local && opts.noLocal) throw new UsageError("--local and --no-local cannot be used together");
  return opts;
}

export class UsageError extends Error {}

class InvalidInput extends Error {}

const own = (map, k) => (Object.hasOwn(map, k) ? map[k] : undefined);
const MAPS = { file: "files", link: "links", settings: "settings" };
const CHECKOUT_NAME = /^[a-z0-9-]+-[0-9a-f]{12}-[0-9a-f]{8}$/;
const LOCK_TOKEN = /^\d+ [0-9a-f-]{36}$/;

function readText(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const d = decodeText(buf);
  if (d.error) throw new InvalidInput(`${file} ${d.error}`);
  return d.text.replace(/\r\n/g, "\n");
}

function parseJson(text, label) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new InvalidInput(`${label} is not valid JSON: ${e.message}`);
  }
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    if (token[0] === '"') continue;
    const n = Number(token);
    if (!Number.isFinite(n) || decimal(token) !== decimal(String(n))) {
      throw new InvalidInput(`${label} contains the number ${token}, which workflow-tools cannot keep exactly. Write it as a string, then run again`);
    }
  }
  return value;
}

function decimal(text) {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  const frac = m[3] ?? "";
  const digits = (m[2] + frac).replace(/^0+/, "");
  if (!digits) return "0";
  const kept = digits.replace(/0+$/, "");
  return `${m[1]}${kept}e${Number(m[4] ?? 0) - frac.length + digits.length - kept.length}`;
}

function loadJson(file, what) {
  const raw = readText(file);
  return raw === null ? null : parseJson(raw, `${what} ${file}`);
}

function expandHome(p, home) {
  return p === "~" ? home : p.startsWith("~/") || p.startsWith("~\\") ? path.join(home, p.slice(2)) : p;
}

function eolLength(text, i) {
  return text.startsWith("\r\n", i) ? 2 : text[i] === "\n" ? 1 : 0;
}

export function parseBlock(text) {
  const count = (s) => text.split(s).length - 1;
  const b = count(BEGIN);
  const e = count(END);
  if (b === 0 && e === 0) return { state: "none" };
  if (b !== 1 || e !== 1) return { state: "malformed", reason: `expected one begin and one end marker, found ${b} and ${e}` };
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (end < start) return { state: "malformed", reason: "the end marker comes before the begin marker" };
  const bodyStart = start + BEGIN.length + eolLength(text, start + BEGIN.length);
  const stop = end + END.length + eolLength(text, end + END.length);
  return { state: "ok", start, stop, body: text.slice(bodyStart, end).replace(/\r\n/g, "\n") };
}

function blockText(body, eol) {
  const text = `${BEGIN}\n${body}${END}\n`;
  return eol === "\n" ? text : text.replace(/\n/g, eol);
}

function emptyState() {
  return { version: 3, options: { hooks: false, external: false, local: null }, files: {}, links: {}, settings: {}, pending: {} };
}

function key(p) {
  return isWin ? normalize(p).toLowerCase() : normalize(p);
}

function inside(p, dir) {
  return samePath(p, dir) || key(p).startsWith(`${key(dir)}${path.sep}`);
}

function listSkills(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && SKILL_NAME.test(d.name) && fs.existsSync(path.join(dir, d.name, "SKILL.md")))
    .map((d) => ({ name: d.name, src: path.join(dir, d.name) }));
}

function machineFile(localDir, hostname) {
  const dir = path.join(localDir, "machines");
  if (!fs.existsSync(dir)) return null;
  const want = `${hostname}.md`.toLowerCase();
  const hit = fs.readdirSync(dir).find((f) => f.toLowerCase() === want);
  return hit ? path.join(dir, hit) : null;
}

export function render({ repo, localDir, hostname }, cli) {
  const base = path.join(repo, "rules", "AGENTS.md");
  const parts = [base, path.join(repo, "overlays", `${cli}.md`), path.join(localDir, "rules.md"), path.join(localDir, "overlays", `${cli}.md`), machineFile(localDir, hostname)]
    .filter(Boolean)
    .map((f) => ({ f, t: readText(f) }));
  if (!parts[0].t?.trim()) throw new InvalidInput(`${base} is missing or empty. Restore it, then run again`);
  const used = parts.filter(({ t }) => t && t.trim());
  for (const { f, t } of used) {
    if (t.includes(BEGIN) || t.includes(END)) throw new InvalidInput(`${f} contains a workflow-tools marker. Remove it, then run again`);
  }
  const repoPath = posix(repo);
  const header = `Generated by workflow-tools. Edit the source files in \`${repoPath}\`, then run \`node ${repoPath}/install.mjs --apply\`.`;
  return `${header}\n\n${used.map(({ t }) => t.trim()).join("\n\n").replaceAll("<workflow-tools>", repoPath)}\n`;
}

export function agentHomes({ env, home }) {
  return [
    { cli: "claude", dir: env.CLAUDE_CONFIG_DIR || path.join(home, ".claude") },
    { cli: "codex", dir: env.CODEX_HOME || path.join(home, ".codex") },
    { cli: "gemini", dir: path.join(home, ".gemini") },
    { cli: "opencode", dir: path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode") },
    { cli: "vibe", dir: env.VIBE_HOME || path.join(home, ".vibe") },
  ];
}

function discoverTargets(ctx, localConfig) {
  const { home } = ctx;
  const defaults = agentHomes(ctx);
  const extra = (localConfig?.homes ?? []).map((h) => ({ cli: h.cli, dir: expandHome(h.dir, home) }));
  const targets = [];
  for (const t of [...defaults, ...extra]) {
    if (!lstatOrNull(t.dir)) continue;
    if (targets.some((o) => o.cli === t.cli && samePath(o.dir, t.dir))) continue;
    targets.push({ ...t, dir: normalize(t.dir) });
  }
  for (const t of targets) {
    const file = path.join(t.dir, FILES[t.cli]);
    const other = targets.find((o) => o.cli !== t.cli && samePath(path.join(o.dir, FILES[o.cli]), file));
    if (other) throw new InvalidInput(`${other.cli} and ${t.cli} both use ${posix(file)}. Give one of them another folder`);
    const skills = skillsDirFor(t, home);
    const shares = targets.find((o) => o.cli !== t.cli && samePath(skillsDirFor(o, home), skills));
    if (shares) throw new InvalidInput(`${shares.cli} and ${t.cli} both use ${posix(skills)}. Give one of them another folder`);
  }
  return targets;
}

function skillsDirFor(t, home) {
  if (t.cli === "vibe") return path.join(home, ".agents", "skills");
  return path.join(t.dir, "skills");
}

function validateLocalConfig(cfg, file) {
  if (cfg === null) return null;
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new InvalidInput(`${file} must be a JSON object`);
  if (cfg.homes !== undefined) {
    if (!Array.isArray(cfg.homes)) throw new InvalidInput(`${file}: "homes" must be a list`);
    for (const h of cfg.homes) {
      if (!h || !CLIS.includes(h.cli) || typeof h.dir !== "string" || !h.dir) {
        throw new InvalidInput(`${file}: each home needs "cli" (one of ${CLIS.join(", ")}) and "dir"`);
      }
    }
  }
  return cfg;
}

function loadExternal(repo) {
  const file = path.join(repo, "third-party.json");
  const data = loadJson(file, "third-party list");
  if (!data) return [];
  if (!Array.isArray(data.repos)) throw new InvalidInput(`${file}: "repos" must be a list`);
  const ids = new Set();
  return data.repos.map((r) => {
    if (!/^[a-z0-9-]+$/.test(r?.id ?? "") || !/^(https|file):\/\//.test(r.url ?? "") || !/^[0-9a-f]{40}$/.test(r.commit ?? "")) {
      throw new InvalidInput(`${file}: each repo needs an "id" (a-z, 0-9, -), an https or file "url" and a full 40-character "commit"`);
    }
    if (ids.has(r.id)) throw new InvalidInput(`${file}: the id ${r.id} is used twice`);
    ids.add(r.id);
    const skills = r.skills ?? {};
    if (!skills || typeof skills !== "object" || Array.isArray(skills)) throw new InvalidInput(`${file}: "skills" of ${r.id} must be an object`);
    for (const [name, sub] of Object.entries(skills)) {
      if (!SKILL_NAME.test(name)) throw new InvalidInput(`${file}: the skill name "${name}" of ${r.id} must be a plain folder name (A-Z, a-z, 0-9, ., _, -)`);
      if (typeof sub !== "string" || path.isAbsolute(sub) || sub.split(/[\\/]/).includes("..")) {
        throw new InvalidInput(`${file}: skill paths of ${r.id} must stay inside the repo`);
      }
    }
    return { id: r.id, url: r.url, commit: r.commit, skills };
  });
}

function checkoutName(r) {
  return `${r.id}-${r.commit.slice(0, 12)}-${sha256(sparsePatterns(r) ?? "").slice(0, 8)}`;
}

function externalDir(stateDir, r) {
  return path.join(stateDir, "external", checkoutName(r));
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function sparsePatterns(r) {
  const paths = Object.values(r.skills).map((p) => posix(p).replace(/\/+$/, "").replace(/^(\.\/)+/, ""));
  if (paths.some((p) => p === "" || p === ".")) return null;
  return `${paths.map((p) => `/${p}/`).join("\n")}\n`;
}

function manifestPath(dir, name = path.basename(dir)) {
  return path.join(path.dirname(dir), ".manifests", `${name}.json`);
}

function walkTree(root) {
  const files = Object.create(null);
  const visit = (rel) => {
    for (const d of fs.readdirSync(rel ? path.join(root, rel) : root, { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      const full = path.join(root, r);
      if (d.isSymbolicLink()) files[r] = { link: fs.readlinkSync(full) };
      else if (d.isDirectory()) visit(r);
      else if (d.isFile()) files[r] = { sha256: hashBytes(fs.readFileSync(full)) };
      else files[r] = { other: true };
    }
  };
  visit("");
  return files;
}

function checkoutStatus(dir, r = null, name = path.basename(dir)) {
  const st = lstatOrNull(dir);
  if (!st) return "absent";
  if (!st.isDirectory() || !CHECKOUT_NAME.test(name)) return "foreign";
  let m;
  try {
    m = JSON.parse(fs.readFileSync(manifestPath(dir, name), "utf8"));
  } catch {
    return "foreign";
  }
  if (!m || typeof m !== "object" || typeof m.id !== "string" || typeof m.commit !== "string" || !m.files || typeof m.files !== "object") return "foreign";
  let expected;
  try {
    expected = checkoutName(m);
  } catch {
    return "foreign";
  }
  if (expected !== name || (r && (m.id !== r.id || m.commit !== r.commit))) return "foreign";
  const have = walkTree(dir);
  const names = Object.keys(have);
  if (names.length !== Object.keys(m.files).length) return "changed";
  for (const n of names) if (!Object.hasOwn(m.files, n) || !isDeepStrictEqual(have[n], m.files[n])) return "changed";
  return "intact";
}

function fetchPinned(r, dir) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(path.dirname(dir), `.partial-${r.id}-`));
  try {
    git(tmp, "init", "-q");
    git(tmp, "config", "core.longpaths", "true");
    git(tmp, "config", "core.autocrlf", "false");
    const patterns = sparsePatterns(r);
    if (patterns) {
      fs.mkdirSync(path.join(tmp, ".git", "info"), { recursive: true });
      fs.writeFileSync(path.join(tmp, ".git", "info", "sparse-checkout"), patterns);
      git(tmp, "config", "core.sparseCheckout", "true");
    }
    git(tmp, "remote", "add", "origin", r.url);
    git(tmp, "fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", r.commit);
    git(tmp, "-c", "advice.detachedHead=false", "checkout", "-q", "--detach", "FETCH_HEAD");
    if (git(tmp, "rev-parse", "HEAD").trim() !== r.commit) throw new Error(`${r.url} did not give commit ${r.commit}`);
    for (const sub of Object.values(r.skills)) {
      if (!fs.existsSync(path.join(tmp, sub, "SKILL.md"))) throw new Error(`${r.url} has no ${posix(path.join(sub, "SKILL.md"))} at ${r.commit}`);
    }
    fs.rmSync(path.join(tmp, ".git"), { recursive: true, force: true });
    const files = walkTree(tmp);
    renameRetry(tmp, dir, () => {
      if (lstatOrNull(dir)) throw new Error("it was created while workflow-tools ran. It was kept");
    });
    writeAtomic(manifestPath(dir), `${JSON.stringify({ id: r.id, url: r.url, commit: r.commit, skills: r.skills, files }, null, 2)}\n`);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

function removeCheckout(dir) {
  const trash = path.join(path.dirname(dir), `.removing-${path.basename(dir)}-${process.pid}`);
  renameRetry(dir, trash);
  if (checkoutStatus(trash, null, path.basename(dir)) !== "intact") {
    renameRetry(trash, dir);
    throw new Error("it changed while workflow-tools ran. It was kept");
  }
  fs.rmSync(manifestPath(dir), { force: true });
  fs.rmSync(trash, { recursive: true, force: true });
}

function removeEmptyDirs(...dirs) {
  for (const d of dirs) {
    try {
      fs.rmdirSync(d);
    } catch {}
  }
}

function readFileState(file) {
  const st = lstatOrNull(file);
  if (!st) return { st: null, buf: null };
  if (!st.isFile()) return { st, buf: null };
  return { st, buf: fs.readFileSync(file) };
}

function assertUnchanged(file, before) {
  const now = readFileState(file);
  const same = before.buf === null ? now.st === null : now.buf !== null && now.buf.equals(before.buf);
  if (!same) throw new Error("it changed while workflow-tools ran. It was kept. Run again");
}

function blockHash(file) {
  const { buf } = readFileState(file);
  if (!buf) return null;
  const d = decodeText(buf);
  if (d.error) return null;
  const b = parseBlock(d.text);
  return b.state === "ok" ? sha256(b.body) : null;
}

function settle(p) {
  if (p.kind === "file") {
    const h = blockHash(p.path);
    return [p.record, p.prev].find((o) => o && o.hash === h) ?? null;
  }
  if (p.kind === "link") {
    const t = lstatOrNull(p.path)?.isSymbolicLink() ? linkTarget(p.path) : null;
    return t && p.prev && samePath(p.prev.target, t) ? p.prev : null;
  }
  const { buf } = readFileState(p.path);
  const h = buf ? hashBytes(buf) : "absent";
  if (h === p.after) return p.record;
  if (h === p.before) return p.prev;
  const hooks = [...(p.record?.hooks ?? [])];
  for (const b of p.prev?.hooks ?? []) if (!hooks.some((a) => claudeSettings.sameHook(a, b))) hooks.push(b);
  const deny = [...new Set([...(p.record?.deny ?? []), ...(p.prev?.deny ?? [])])];
  return hooks.length || deny.length ? { path: p.path, cli: "claude", hooks, deny, uncertain: true } : null;
}

function settleInto(state, p) {
  const map = state[MAPS[p.kind]];
  let rec = null;
  try {
    rec = settle(p);
  } catch {
    rec = null;
  }
  if (rec) map[p.key] = rec;
  else delete map[p.key];
}

function plan(ctx, state, opts) {
  const actions = [];
  const add = (a) => actions.push(a);
  const { repo, home, stateDir } = ctx;
  const uninstall = opts.uninstall;
  const scoped = Boolean(opts.clis);
  const inScope = (cli) => !scoped || opts.clis.includes(cli);
  const remembered = state.options.local ?? null;
  const options = {
    hooks: !uninstall && (opts.hooks ?? state.options.hooks ?? false),
    external: !uninstall && (opts.external ?? state.options.external ?? false),
    local: opts.noLocal ? null : opts.local ? normalize(opts.local) : remembered,
  };
  const localDir = options.local ?? path.join(repo, "local");
  if (opts.local && !fs.existsSync(localDir)) throw new InvalidInput(`--local ${localDir} does not exist`);
  if (!opts.local && !opts.noLocal && remembered && !fs.existsSync(remembered)) {
    throw new InvalidInput(`the private layer ${remembered} from an earlier run is missing. Restore it, pass --local with its new place, or pass --no-local`);
  }
  const localConfigFile = path.join(localDir, "config.json");
  const localConfig = validateLocalConfig(loadJson(localConfigFile, "local config"), localConfigFile);
  const targets = discoverTargets(ctx, localConfig).filter((t) => inScope(t.cli));
  const hooksDir = posix(path.join(repo, "tools", "claude-hooks"));
  if (options.hooks) {
    for (const h of claudeSettings.desiredHooks(hooksDir)) {
      for (const f of h.hook.args) {
        if (!fs.statSync(f, { throwIfNoEntry: false })?.isFile()) throw new InvalidInput(`${f} is missing or is not a file. Restore it, then run again`);
      }
    }
  }
  const renderCtx = { repo, localDir, hostname: ctx.hostname };
  const rendered = new Map();
  const renderFor = (cli) => {
    if (!rendered.has(cli)) rendered.set(cli, render(renderCtx, cli));
    return rendered.get(cli);
  };
  const next = structuredClone(state);
  next.version = emptyState().version;
  if (!uninstall) next.options = options;
  const recordedJob = (rec) => inScope(rec.cli ?? "claude") && (uninstall || fs.existsSync(path.dirname(rec.path)));

  const fileJobs = targets.map((t) => ({ cli: t.cli, file: path.join(t.dir, FILES[t.cli]) }));
  for (const rec of Object.values(state.files)) {
    if (!recordedJob(rec) || fileJobs.some((j) => samePath(j.file, rec.path))) continue;
    fileJobs.push({ cli: rec.cli, file: rec.path });
  }
  for (const { cli, file } of fileJobs) {
    const k = key(file);
    const rec = own(state.files, k);
    if (rec && rec.cli !== cli) {
      add({ issue: "conflict", what: `is managed by workflow-tools for ${rec.cli}, so it is left alone for ${cli}. Give ${cli} another folder`, path: file });
      continue;
    }
    const before = readFileState(file);
    if (before.st && !before.st.isFile()) {
      add({ issue: "conflict", what: "is not a regular file (a link?), left alone", path: file });
      continue;
    }
    let raw = "";
    let bom = "";
    if (before.buf) {
      const d = decodeText(before.buf);
      if (d.error) {
        add({ issue: "conflict", what: `${d.error}. workflow-tools left it alone`, path: file });
        continue;
      }
      raw = d.text;
      bom = d.bom;
    }
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const block = parseBlock(raw);
    if (block.state === "malformed") {
      add({ issue: "invalid", what: `has a broken workflow-tools block: ${block.reason}`, path: file });
      continue;
    }
    const current = block.state === "ok" ? sha256(block.body) : null;
    const owned = Boolean(rec && current && rec.hash === current);
    const sepLen = block.state === "ok" && (rec?.sep ?? true) ? eolLength(raw, block.stop) : 0;
    const write = (content) => writeAtomic(file, bom + content, () => assertUnchanged(file, before));
    if (uninstall) {
      if (block.state === "none") {
        delete next.files[k];
        continue;
      }
      if (!owned && !opts.force) {
        add({ issue: "conflict", what: "has a block that was edited by hand. Run with --force to remove it", path: file });
        continue;
      }
      const rest = raw.slice(0, block.start) + raw.slice(block.stop + sepLen);
      const removeFile = owned && rec.created && !rest.trim();
      add({
        issue: "drift",
        what: removeFile ? "delete the file that workflow-tools created" : "remove the instruction block",
        path: file,
        pending: { kind: "file", key: k, path: file, prev: owned ? rec : null, record: null },
        run: (io) => {
          io.backup(file, before.buf);
          if (!removeFile) return write(rest);
          assertUnchanged(file, before);
          fs.rmSync(file);
        },
      });
      continue;
    }
    const body = renderFor(cli);
    const record = { path: file, cli, hash: sha256(body), created: owned ? Boolean(rec.created) : !before.st, sep: sepLen > 0 };
    if (block.state === "ok" && block.body === body) {
      next.files[k] = record;
      continue;
    }
    if (block.state === "ok" && !owned && !opts.force) {
      add({
        issue: "conflict",
        what: "has a block that was edited by hand. Move your edits to your local layer, then run with --force (a backup is kept)",
        path: file,
      });
      continue;
    }
    const blk = blockText(body, eol);
    const tail = block.state === "ok" ? raw.slice(block.stop + sepLen) : raw;
    record.sep = block.state === "ok" ? sepLen > 0 : tail.length > 0;
    const newText = (block.state === "ok" ? raw.slice(0, block.start) : "") + blk + (record.sep ? eol : "") + tail;
    add({
      issue: "drift",
      what: block.state === "ok" ? "update the instruction block" : before.st ? "add the instruction block (your text stays below it)" : "create with the instruction block",
      path: file,
      pending: { kind: "file", key: k, path: file, prev: owned ? rec : null, record },
      run: (io) => {
        if (before.buf) io.backup(file, before.buf);
        write(newText);
      },
    });
  }

  const external = loadExternal(repo);
  const extRoot = path.join(stateDir, "external");
  const readyNow = new Set();
  const wantedDirs = [];
  const fetches = [];
  const usable = new Set();
  if (options.external) {
    for (const r of external) {
      const dir = externalDir(stateDir, r);
      wantedDirs.push(dir);
      const status = checkoutStatus(dir, r);
      if (status === "intact") {
        readyNow.add(r.id);
        usable.add(r.id);
      } else if (status === "absent") {
        usable.add(r.id);
        fetches.push({
          issue: "drift",
          what: `fetch ${r.url} at ${r.commit.slice(0, 12)}`,
          path: dir,
          run: () => {
            fetchPinned(r, dir);
            readyNow.add(r.id);
          },
        });
      } else if (status === "foreign") {
        add({ issue: "conflict", what: "exists and was not made by workflow-tools. Move it away so that workflow-tools can fetch the pinned skills", path: dir });
      } else {
        add({ issue: "conflict", what: "has local changes, so its skills are not linked. Keep your changes elsewhere, then delete the folder so that workflow-tools can fetch it again", path: dir });
      }
    }
  }

  const skills = [...listSkills(path.join(repo, "skills"))];
  for (const s of listSkills(path.join(localDir, "skills"))) {
    const i = skills.findIndex((o) => o.name === s.name);
    if (i >= 0) skills[i] = s;
    else skills.push(s);
  }
  for (const r of external) {
    if (!usable.has(r.id)) continue;
    for (const [name, sub] of Object.entries(r.skills)) {
      if (!skills.some((s) => s.name === name)) skills.push({ name, src: path.join(externalDir(stateDir, r), sub), external: r });
    }
  }

  const removals = [];
  const creations = [];
  const leaving = new Set();
  const skillDirs = [];
  for (const t of targets) {
    const dir = normalize(skillsDirFor(t, home));
    if (!skillDirs.some((d) => samePath(d.dir, dir))) skillDirs.push({ dir, cli: t.cli });
  }
  if (!uninstall) {
    for (const rec of Object.values(state.links)) {
      const dir = normalize(path.dirname(rec.path));
      if (!inScope(rec.cli) || !fs.existsSync(dir) || skillDirs.some((d) => samePath(d.dir, dir))) continue;
      skillDirs.push({ dir, cli: rec.cli });
    }
  }
  const unrecorded = (dest, name) =>
    add({ issue: "note", what: `links to the ${name} skill, but workflow-tools has no record that it made this link. It is left alone: delete it if you do not want it`, path: dest });
  const targetOf = (p) => (lstatOrNull(p)?.isSymbolicLink() ? linkTarget(p) : null);
  const removeRecorded = (k, rec) => {
    const t = targetOf(rec.path);
    if (!t || !samePath(t, rec.target)) {
      delete next.links[k];
      return;
    }
    leaving.add(k);
    removals.push({
      issue: "drift",
      what: "remove the skill link (the target stays)",
      path: rec.path,
      pending: { kind: "link", key: k, path: rec.path, prev: rec, record: null },
      run: () => {
        if (!samePath(targetOf(rec.path) ?? "", rec.target)) throw new Error("it was changed while workflow-tools ran. It was kept");
        removeLink(rec.path);
      },
    });
  };
  if (uninstall) {
    for (const [k, rec] of Object.entries(state.links)) if (inScope(rec.cli)) removeRecorded(k, rec);
    for (const { dir } of skillDirs) {
      for (const s of skills) {
        const dest = path.join(dir, s.name);
        const t = own(state.links, key(dest)) ? null : targetOf(dest);
        if (t && samePath(t, s.src)) unrecorded(dest, s.name);
      }
    }
  } else {
    for (const { dir, cli } of skillDirs) {
      for (const s of skills) {
        const dest = path.join(dir, s.name);
        const k = key(dest);
        const rec = own(state.links, k);
        if (rec && rec.cli !== cli) {
          add({ issue: "conflict", what: `is managed by workflow-tools for ${rec.cli}, so it is left alone for ${cli}`, path: dest });
          continue;
        }
        const st = lstatOrNull(dest);
        const target = targetOf(dest);
        const record = { path: dest, cli, target: normalize(s.src) };
        const ready = () => {
          if (s.external && !readyNow.has(s.external.id)) throw new Error(`the checkout of ${s.external.id} is not ready`);
          if (!fs.existsSync(path.join(s.src, "SKILL.md"))) throw new Error(`${s.src} has no SKILL.md`);
        };
        if (!st) {
          creations.push({
            issue: "drift",
            what: `link the ${s.name} skill`,
            path: dest,
            pending: { kind: "link", key: k, path: dest, prev: null, record },
            run: () => {
              ready();
              if (lstatOrNull(dest)) throw new Error("it was created while workflow-tools ran. It was kept");
              makeDirLink(s.src, dest);
            },
          });
        } else if (rec && target && samePath(target, rec.target)) {
          if (samePath(target, s.src)) {
            next.links[k] = record;
            continue;
          }
          leaving.add(k);
          creations.push({
            issue: "drift",
            what: `point the ${s.name} skill link to ${posix(s.src)}`,
            path: dest,
            pending: { kind: "link", key: k, path: dest, prev: rec, record },
            run: () => {
              ready();
              if (!samePath(targetOf(dest) ?? "", rec.target)) throw new Error("it was changed while workflow-tools ran. It was kept");
              removeLink(dest);
              makeDirLink(s.src, dest);
            },
          });
        } else {
          if (rec) delete next.links[k];
          if (target && samePath(target, s.src)) {
            unrecorded(dest, s.name);
            continue;
          }
          const where = target ? `links to ${posix(target)}` : "exists";
          add({ issue: "conflict", what: `${where} and does not come from workflow-tools, so ${s.name} is not linked here`, path: dest });
        }
      }
      for (const [k, rec] of Object.entries(state.links)) {
        if (!inScope(rec.cli) || !samePath(path.dirname(rec.path), dir)) continue;
        if (skills.some((s) => key(path.join(dir, s.name)) === k)) continue;
        removeRecorded(k, rec);
      }
    }
  }

  const drops = [];
  const tidy = [];
  const manifests = path.join(extRoot, ".manifests");
  if (!(uninstall && scoped) && fs.existsSync(manifests)) {
    for (const f of fs.readdirSync(manifests)) {
      const dir = path.join(extRoot, f.replace(/\.json$/, ""));
      if (!f.endsWith(".json") || lstatOrNull(dir) || wantedDirs.some((w) => samePath(w, dir))) continue;
      tidy.push(() => {
        if (!lstatOrNull(dir)) fs.rmSync(path.join(manifests, f), { force: true });
      });
    }
    tidy.push(() => removeEmptyDirs(manifests, extRoot));
  }
  if (!(uninstall && scoped) && fs.existsSync(extRoot)) {
    const kept = Object.entries(next.links)
      .filter(([k]) => !leaving.has(k))
      .map(([, rec]) => rec.target);
    for (const d of fs.readdirSync(extRoot, { withFileTypes: true })) {
      const dir = path.join(extRoot, d.name);
      if (d.name === ".manifests" || wantedDirs.some((w) => samePath(w, dir))) continue;
      if (d.name.startsWith(".partial-")) {
        add({ issue: "note", what: "is left from a fetch that stopped. You can delete it", path: dir });
        continue;
      }
      if (d.name.startsWith(".removing-")) {
        add({ issue: "note", what: "is left from a delete that stopped. You can delete it", path: dir });
        continue;
      }
      const status = checkoutStatus(dir);
      if (status === "changed") {
        add({ issue: "conflict", what: "has local changes, so workflow-tools did not delete it. Keep your changes elsewhere, then delete the folder", path: dir });
        continue;
      }
      if (status !== "intact") {
        add({ issue: "note", what: "was not made by workflow-tools, left alone", path: dir });
        continue;
      }
      if (kept.some((t) => inside(t, dir))) continue;
      drops.push({
        issue: "drift",
        what: "delete the third-party checkout that is no longer used",
        path: dir,
        run: () => {
          const user = Object.values(next.links).find((l) => inside(l.target, dir));
          if (user) throw new Error(`${user.path} still links into it. It was kept`);
          removeCheckout(dir);
          removeEmptyDirs(manifests, extRoot);
        },
      });
    }
  }

  const settingsJobs = targets.filter((t) => t.cli === "claude").map((t) => path.join(t.dir, "settings.json"));
  for (const rec of Object.values(state.settings)) {
    if (settingsJobs.some((f) => samePath(f, rec.path))) continue;
    if (!recordedJob(rec)) {
      if (inScope("claude")) delete next.settings[key(rec.path)];
      continue;
    }
    settingsJobs.push(rec.path);
  }
  for (const file of settingsJobs) {
    const k = key(file);
    let owned = own(state.settings, k) ?? null;
    if (!options.hooks && !owned) continue;
    const before = readFileState(file);
    if (before.st && !before.st.isFile()) {
      add({ issue: "conflict", what: "is not a regular file (a link?), left alone", path: file });
      continue;
    }
    if (!before.st && !options.hooks) {
      delete next.settings[k];
      continue;
    }
    let current = {};
    let bom = "";
    if (before.buf) {
      const d = decodeText(before.buf);
      if (d.error) {
        add({ issue: "conflict", what: `${d.error}. workflow-tools left it alone`, path: file });
        continue;
      }
      bom = d.bom;
      try {
        current = parseJson(d.text, "it");
        claudeSettings.validate(current);
      } catch (e) {
        add({ issue: "invalid", what: `cannot be read: ${e.message}`, path: file });
        continue;
      }
    }
    if (owned?.uncertain) {
      if (isDeepStrictEqual(claudeSettings.removeOwned(current, owned), current)) owned = null;
      else if (!opts.force) {
        add({
          issue: "conflict",
          what: "changed after a run that stopped, so workflow-tools cannot tell which hooks and deny rules it added. Remove them by hand, or run with --force to treat them as added by workflow-tools",
          path: file,
        });
        continue;
      } else owned = { path: file, cli: "claude", hooks: owned.hooks, deny: owned.deny };
    }
    const result = options.hooks
      ? claudeSettings.applyManaged(current, owned ?? {}, hooksDir)
      : { settings: claudeSettings.removeOwned(current, owned), owned: null };
    const record = result.owned ? { path: file, cli: "claude", hooks: result.owned.hooks, deny: result.owned.deny } : null;
    if (isDeepStrictEqual(result.settings, current)) {
      if (record) next.settings[k] = record;
      else delete next.settings[k];
      continue;
    }
    const bytes = Buffer.from(`${bom}${JSON.stringify(result.settings, null, 2)}\n`);
    add({
      issue: "drift",
      what: options.hooks ? "add the hooks and deny rules" : "remove the hooks and deny rules",
      path: file,
      pending: { kind: "settings", key: k, path: file, prev: owned, record, before: before.buf ? hashBytes(before.buf) : "absent", after: hashBytes(bytes) },
      run: (io) => {
        if (before.buf) io.backup(file, before.buf);
        writeAtomic(file, bytes, () => assertUnchanged(file, before));
      },
    });
  }

  actions.push(...removals, ...fetches, ...creations, ...drops);
  return { actions, next, targets, localDir, tidy };
}

function tilde(p, home) {
  const n = normalize(p);
  const h = normalize(home);
  const within = isWin ? n.toLowerCase().startsWith(`${h.toLowerCase()}${path.sep}`) : n.startsWith(`${h}${path.sep}`);
  return within ? `~/${posix(n.slice(h.length + 1))}` : posix(n);
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function createWithContent(file, text) {
  const tmp = `${file}.${process.pid}-${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: "wx" });
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === "EEXIST") return false;
    if (!["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"].includes(e.code)) throw e;
    try {
      fs.writeFileSync(file, text, { flag: "wx" });
      return true;
    } catch (e2) {
      if (e2.code === "EEXIST") return false;
      throw e2;
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readOrNull(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

function livePid(text) {
  const pid = text && LOCK_TOKEN.test(text) ? Number(text.split(" ")[0]) : null;
  return pid !== null && processAlive(pid) ? pid : null;
}

function takeLock(stateDir) {
  const lock = path.join(stateDir, "lock");
  const recover = `${lock}.recover`;
  fs.mkdirSync(stateDir, { recursive: true });
  const token = `${process.pid} ${crypto.randomUUID()}`;
  const releaseOf = (file) => () => {
    try {
      if (fs.readFileSync(file, "utf8") === token) fs.rmSync(file);
    } catch {}
  };
  const busy = (pid) => ({ busy: pid, paths: [lock, recover].filter((f) => lstatOrNull(f)) });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (createWithContent(lock, token)) return { release: releaseOf(lock) };
    const seen = readOrNull(lock);
    if (seen === null) continue;
    if (!LOCK_TOKEN.test(seen)) return busy(null);
    const pid = livePid(seen);
    if (pid !== null) return busy(pid);
    if (!createWithContent(recover, token)) return busy(livePid(readOrNull(recover)));
    try {
      if (readOrNull(lock) === seen) fs.rmSync(lock);
    } finally {
      releaseOf(recover)();
    }
  }
  return busy(null);
}

export function run({ argv, repo, home, env, hostname, out = console.log, now = new Date() }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      out(`${e.message}\n\n${USAGE}`);
      return 2;
    }
    throw e;
  }
  if (opts.help) {
    out(USAGE);
    return 0;
  }
  const stateDir = env.WORKFLOW_TOOLS_HOME ? normalize(env.WORKFLOW_TOOLS_HOME) : path.join(home, ".workflow-tools");
  const stateFile = path.join(stateDir, "state.json");
  const ctx = { repo: normalize(repo), home: normalize(home), env, hostname, stateDir };
  let lock = null;
  if (opts.apply) {
    lock = takeLock(stateDir);
    if (!lock.release) {
      const who = lock.busy ? ` (process ${lock.busy})` : "";
      const files = lock.paths.length ? lock.paths : [path.join(stateDir, "lock")];
      out(`Another workflow-tools run${who} may be changing this home. Wait for it to end. If no run is active, delete ${files.join(" and ")}.`);
      return 2;
    }
  }
  try {
    return execute(ctx, opts, stateFile, out, now);
  } finally {
    lock?.release();
  }
}

function loadState(stateFile) {
  const saved = loadJson(stateFile, "state file") ?? {};
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new InvalidInput(`state file ${stateFile} must be a JSON object`);
  if (Object.keys(saved).length && saved.version !== emptyState().version) {
    throw new InvalidInput(`state file ${stateFile} comes from another workflow-tools version. Uninstall with that version first, or delete the file when nothing is installed`);
  }
  const state = emptyState();
  for (const k of ["files", "links", "settings", "pending", "options"]) {
    if (saved[k] === undefined) continue;
    if (!saved[k] || typeof saved[k] !== "object" || Array.isArray(saved[k])) throw new InvalidInput(`state file ${stateFile}: "${k}" must be an object`);
    state[k] = k === "options" ? { ...state.options, ...saved.options } : saved[k];
  }
  for (const p of Object.values(state.pending)) settleInto(state, p);
  state.pending = {};
  return state;
}

function execute(ctx, opts, stateFile, out, now) {
  const { stateDir } = ctx;
  let result;
  try {
    result = plan(ctx, loadState(stateFile), opts);
  } catch (e) {
    if (e instanceof InvalidInput) {
      out(`invalid: ${e.message}`);
      return 2;
    }
    throw e;
  }
  const { actions, next, targets, localDir, tidy } = result;
  const show = (p) => tilde(p, ctx.home);
  out(`workflow-tools at ${posix(ctx.repo)}`);
  out(`local layer: ${fs.existsSync(localDir) ? show(localDir) : "none"}`);
  out(`CLIs found: ${targets.length ? targets.map((t) => `${t.cli} (${show(t.dir)})`).join(", ") : "none"}`);
  const of = (issue) => actions.filter((a) => a.issue === issue);
  const [invalid, drift, conflicts, notes] = ["invalid", "drift", "conflict", "note"].map(of);
  for (const a of invalid) out(`  invalid   ${show(a.path)}: ${a.what}`);
  if (invalid.length) {
    out("Nothing was changed. Fix the files above, then run again.");
    return 2;
  }
  for (const a of conflicts) out(`  conflict  ${show(a.path)}: ${a.what}`);
  for (const a of notes) out(`  note      ${show(a.path)}: ${a.what}`);
  if (!opts.apply) {
    for (const a of drift) out(`  change    ${show(a.path)}: ${a.what}`);
    if (opts.check) {
      out(drift.length || conflicts.length ? "Not current." : "Current.");
      return drift.length || conflicts.length ? 1 : 0;
    }
    out(drift.length ? "Dry run: nothing was changed. Run again with --apply to make these changes." : "Nothing to change.");
    return 0;
  }
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backups = path.join(stateDir, "backups", stamp);
  const io = {
    backup: (file, buf) => {
      const rel = tilde(file, ctx.home).replace(/^~\//, "").replace(/:/g, "");
      const dest = path.join(backups, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    },
  };
  const save = () => writeAtomic(stateFile, `${JSON.stringify(next, null, 2)}\n`);
  save();
  let failed = 0;
  for (const a of drift) {
    const p = a.pending;
    const slot = p && `${p.kind}:${p.key}`;
    try {
      if (p) {
        next.pending[slot] = p;
        save();
      }
      a.run(io);
      if (p) {
        if (p.record) next[MAPS[p.kind]][p.key] = p.record;
        else delete next[MAPS[p.kind]][p.key];
      }
      out(`  done      ${show(a.path)}: ${a.what}`);
    } catch (e) {
      if (p) {
        if (p.prev) next[MAPS[p.kind]][p.key] = p.prev;
        else delete next[MAPS[p.kind]][p.key];
      }
      failed++;
      out(`  failed    ${show(a.path)}: ${a.what}: ${e.message}`);
    }
    if (p) delete next.pending[slot];
    save();
  }
  for (const t of tidy) {
    try {
      t();
    } catch {}
  }
  if (opts.uninstall && !opts.clis && !failed && !conflicts.length) {
    next.options = emptyState().options;
    const empty = ["files", "links", "settings"].every((m) => !Object.keys(next[m]).length);
    if (empty) fs.rmSync(stateFile, { force: true });
    else save();
  }
  if (fs.existsSync(backups)) out(`Backups of changed files: ${show(backups)}`);
  if (failed || conflicts.length) {
    out(`${failed} failed, ${conflicts.length} conflicts left. See the lines above.`);
    return 1;
  }
  out(opts.uninstall ? "Removed." : "Installed.");
  return 0;
}
