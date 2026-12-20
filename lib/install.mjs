import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { isWin, normalize, samePath, posix, sha256, lstatOrNull, linkTarget, writeAtomic, makeDirLink, removeLink, decodeText } from "./fsutil.mjs";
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
  --force            Replace an instruction block that was edited by hand. A backup is kept.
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

function expandHome(p, home) {
  return p === "~" ? home : p.startsWith("~/") || p.startsWith("~\\") ? path.join(home, p.slice(2)) : p;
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
  const bodyStart = start + BEGIN.length + (text[start + BEGIN.length] === "\n" ? 1 : 0);
  let stop = end + END.length;
  if (text[stop] === "\n") stop++;
  if (text[stop] === "\n") stop++;
  return { state: "ok", start, stop, body: text.slice(bodyStart, end) };
}

function blockText(body) {
  return `${BEGIN}\n${body}${END}\n`;
}

function withEol(text, eol) {
  return eol === "\n" ? text : text.replace(/\n/g, eol);
}

function loadJson(file, what) {
  const raw = readText(file);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new InvalidInput(`${what} ${file} is not valid JSON: ${e.message}`);
  }
}

function emptyState() {
  return { version: 2, options: { hooks: false, external: false, local: null }, files: {}, links: {}, settings: {}, external: {} };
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
  const parts = [
    path.join(repo, "rules", "AGENTS.md"),
    path.join(repo, "overlays", `${cli}.md`),
    path.join(localDir, "rules.md"),
    path.join(localDir, "overlays", `${cli}.md`),
    machineFile(localDir, hostname),
  ]
    .filter(Boolean)
    .map((f) => ({ f, t: readText(f) }))
    .filter(({ t }) => t && t.trim());
  for (const { f, t } of parts) {
    if (t.includes(BEGIN) || t.includes(END)) throw new InvalidInput(`${f} contains a workflow-tools marker. Remove it, then run again`);
  }
  const repoPath = posix(repo);
  const header = `Generated by workflow-tools. Edit the source files in \`${repoPath}\`, then run \`node ${repoPath}/install.mjs --apply\`.`;
  return `${header}\n\n${parts.map(({ t }) => t.trim()).join("\n\n").replaceAll("<workflow-tools>", repoPath)}\n`;
}

function discoverTargets(ctx, localConfig) {
  const { env, home } = ctx;
  const defaults = [
    { cli: "claude", dir: env.CLAUDE_CONFIG_DIR || path.join(home, ".claude") },
    { cli: "codex", dir: env.CODEX_HOME || path.join(home, ".codex") },
    { cli: "gemini", dir: path.join(home, ".gemini") },
    { cli: "opencode", dir: path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode") },
    { cli: "vibe", dir: env.VIBE_HOME || path.join(home, ".vibe") },
  ];
  const extra = (localConfig?.homes ?? []).map((h) => ({ cli: h.cli, dir: expandHome(h.dir, home) }));
  const targets = [];
  for (const t of [...defaults, ...extra]) {
    if (ctx.clis && !ctx.clis.includes(t.cli)) continue;
    const st = lstatOrNull(t.dir);
    if (!st) continue;
    if (targets.some((o) => o.cli === t.cli && samePath(o.dir, t.dir))) continue;
    targets.push({ ...t, dir: normalize(t.dir) });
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

function loadExternal(repo, stateDir) {
  const file = path.join(repo, "third-party.json");
  const data = loadJson(file, "third-party list");
  if (!data) return [];
  if (!Array.isArray(data.repos)) throw new InvalidInput(`${file}: "repos" must be a list`);
  const ids = new Set();
  return data.repos.map((r) => {
    if (!/^[a-z0-9-]+$/.test(r.id ?? "") || !/^(https|file):\/\//.test(r.url ?? "") || !/^[0-9a-f]{40}$/.test(r.commit ?? "")) {
      throw new InvalidInput(`${file}: each repo needs an "id" (a-z, 0-9, -), an https or file "url" and a full 40-character "commit"`);
    }
    if (ids.has(r.id)) throw new InvalidInput(`${file}: the id ${r.id} is used twice`);
    ids.add(r.id);
    for (const [name, sub] of Object.entries(r.skills ?? {})) {
      if (!SKILL_NAME.test(name)) throw new InvalidInput(`${file}: the skill name "${name}" of ${r.id} must be a plain folder name (A-Z, a-z, 0-9, ., _, -)`);
      if (typeof sub !== "string" || path.isAbsolute(sub) || sub.split(/[\\/]/).includes("..")) {
        throw new InvalidInput(`${file}: skill paths of ${r.id} must stay inside the repo`);
      }
    }
    return { ...r, dir: path.join(stateDir, "external", r.id) };
  });
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function gitOrNull(dir, ...args) {
  try {
    return git(dir, ...args);
  } catch {
    return null;
  }
}

function sparsePatterns(r) {
  const paths = Object.values(r.skills ?? {}).map((p) => posix(p).replace(/\/+$/, "").replace(/^(\.\/)+/, ""));
  if (paths.some((p) => p === "" || p === ".")) return null;
  return `${paths.map((p) => `/${p}/`).join("\n")}\n`;
}

function externalStatus(r) {
  const head = gitOrNull(r.dir, "rev-parse", "HEAD")?.trim();
  const changes = gitOrNull(r.dir, "status", "--porcelain", "--ignored");
  if (changes === null) return "broken";
  if (changes.trim()) return "changed";
  const sparseFile = path.join(r.dir, ".git", "info", "sparse-checkout");
  const have = fs.existsSync(sparseFile) ? fs.readFileSync(sparseFile, "utf8") : null;
  const complete = Object.values(r.skills ?? {}).every((sub) => fs.existsSync(path.join(r.dir, sub, "SKILL.md")));
  return head === r.commit && have === sparsePatterns(r) && complete ? "current" : "old";
}

function fetchPinned(r) {
  if (!fs.existsSync(path.join(r.dir, ".git"))) {
    fs.mkdirSync(r.dir, { recursive: true });
    git(r.dir, "init", "-q");
  }
  git(r.dir, "config", "core.longpaths", "true");
  const sparseFile = path.join(r.dir, ".git", "info", "sparse-checkout");
  const patterns = sparsePatterns(r);
  if (patterns) {
    fs.mkdirSync(path.dirname(sparseFile), { recursive: true });
    fs.writeFileSync(sparseFile, patterns);
    git(r.dir, "config", "core.sparseCheckout", "true");
  } else {
    fs.rmSync(sparseFile, { force: true });
    git(r.dir, "config", "core.sparseCheckout", "false");
  }
  const remotes = git(r.dir, "remote").split("\n");
  git(r.dir, "remote", remotes.includes("origin") ? "set-url" : "add", "origin", r.url);
  git(r.dir, "fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", r.commit);
  git(r.dir, "-c", "advice.detachedHead=false", "checkout", "-q", "--force", "--detach", "FETCH_HEAD");
  if (externalStatus(r) !== "current") throw new Error(`${r.url} at ${r.commit} did not check out cleanly`);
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
  if (!same) throw new Error("changed while workflow-tools ran. Run again");
}

function plan(ctx, state, opts) {
  const actions = [];
  const add = (a) => actions.push(a);
  const { repo, home } = ctx;
  const uninstall = opts.uninstall;
  const scoped = Boolean(opts.clis);
  const keepsOptions = uninstall && scoped;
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
  const targets = discoverTargets({ ...ctx, clis: opts.clis }, localConfig);
  const renderCtx = { repo, localDir, hostname: ctx.hostname };
  const rendered = new Map();
  const renderFor = (cli) => {
    if (!rendered.has(cli)) rendered.set(cli, render(renderCtx, cli));
    return rendered.get(cli);
  };
  const next = structuredClone(state);
  next.version = emptyState().version;
  next.options = keepsOptions ? state.options : uninstall ? emptyState().options : options;
  const inScope = (cli) => !scoped || opts.clis.includes(cli);

  const fileJobs = targets.map((t) => ({ cli: t.cli, file: path.join(t.dir, FILES[t.cli]), found: true }));
  for (const rec of Object.values(state.files)) {
    if (!inScope(rec.cli) || fileJobs.some((j) => samePath(j.file, rec.path))) continue;
    fileJobs.push({ cli: rec.cli, file: rec.path, found: false });
  }
  for (const job of fileJobs) {
    const { cli, file } = job;
    const k = key(file);
    const rec = state.files[k];
    if (!uninstall && !job.found) continue;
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
    const text = raw.replace(/\r\n/g, "\n");
    const block = parseBlock(text);
    if (block.state === "malformed") {
      add({ issue: "invalid", what: `has a broken workflow-tools block: ${block.reason}`, path: file });
      continue;
    }
    const current = block.state === "ok" ? sha256(block.body) : null;
    const owned = Boolean(rec && current && (rec.hash === current || rec.prev === current));
    const write = (content) => {
      assertUnchanged(file, before);
      writeAtomic(file, bom + withEol(content, eol));
    };
    if (uninstall) {
      if (block.state === "none") {
        delete next.files[k];
        continue;
      }
      if (!owned && !opts.force) {
        add({ issue: "conflict", what: "has a block that was edited by hand. Run with --force to remove it", path: file });
        continue;
      }
      const rest = text.slice(0, block.start) + text.slice(block.stop);
      add({
        issue: "drift",
        what: "remove the instruction block",
        path: file,
        run: (io) => {
          io.backup(file);
          if (!rest.trim() && rec?.created) {
            assertUnchanged(file, before);
            fs.rmSync(file);
          } else write(rest);
          delete next.files[k];
        },
      });
      continue;
    }
    const body = renderFor(cli);
    const hash = sha256(body);
    const created = rec?.created ?? !before.st;
    if (block.state === "ok" && block.body === body) {
      next.files[k] = { path: file, cli, hash, created };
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
    const newText =
      block.state === "ok"
        ? text.slice(0, block.start) + blockText(body) + (text.slice(block.stop) ? `\n${text.slice(block.stop)}` : "")
        : blockText(body) + (text.trim() ? `\n${text}` : "");
    add({
      issue: "drift",
      what: block.state === "ok" ? "update the instruction block" : before.st ? "add the instruction block (your text stays below it)" : "create with the instruction block",
      path: file,
      claim: () => {
        next.files[k] = { path: file, cli, hash, prev: current, created };
      },
      run: (io) => {
        if (before.st) io.backup(file);
        write(newText);
        next.files[k] = { path: file, cli, hash, created };
      },
    });
  }

  const external = loadExternal(repo, ctx.stateDir);
  for (const id of Object.keys(state.external)) {
    if (!external.some((r) => r.id === id)) external.push({ id, dir: path.join(ctx.stateDir, "external", id), skills: {}, retired: true });
  }
  const ready = new Set();
  const held = [];
  const fetches = [];
  const dropExternal = [];
  if (!keepsOptions) {
    for (const r of external) {
      const ours = Boolean(state.external[r.id]);
      const interrupted = state.external[r.id] === "pending";
      const present = Boolean(lstatOrNull(r.dir));
      const wanted = options.external && !r.retired;
      const status = present && fs.existsSync(path.join(r.dir, ".git")) ? externalStatus(r) : present ? "foreign" : "absent";
      if (present && !ours) {
        if (wanted) add({ issue: "conflict", what: "exists and was not made by workflow-tools. Move it away to fetch the pinned skills", path: r.dir });
        held.push(r.dir);
        continue;
      }
      if (present && status === "changed" && !interrupted) {
        add({ issue: "conflict", what: "has local changes. Keep them elsewhere, then delete the folder so that workflow-tools can fetch it again", path: r.dir });
        held.push(r.dir);
        continue;
      }
      if (wanted) {
        if (status === "current") {
          next.external[r.id] = r.commit;
          ready.add(r.id);
          continue;
        }
        ready.add(r.id);
        fetches.push({
          issue: "drift",
          what: `fetch ${r.url} at ${r.commit.slice(0, 12)}`,
          path: r.dir,
          claim: () => {
            next.external[r.id] = "pending";
          },
          run: () => {
            fetchPinned(r);
            next.external[r.id] = r.commit;
          },
        });
      } else if (ours) {
        if (!present) {
          delete next.external[r.id];
          continue;
        }
        dropExternal.push({
          issue: "drift",
          what: "delete the fetched third-party checkout",
          path: r.dir,
          run: () => {
            const user = Object.values(next.links).find((l) => inside(l.target, r.dir));
            if (user) throw new Error(`${user.path} still links into it. Run without --cli to remove all its links first`);
            if (externalStatus(r) === "changed" && state.external[r.id] !== "pending") throw new Error("it has local changes now. It was kept");
            fs.rmSync(r.dir, { recursive: true, force: true });
            delete next.external[r.id];
            const parent = path.dirname(r.dir);
            if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
          },
        });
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
    if (!ready.has(r.id)) continue;
    for (const [name, sub] of Object.entries(r.skills ?? {})) {
      if (!skills.some((s) => s.name === name)) skills.push({ name, src: path.join(r.dir, sub), external: r });
    }
  }

  const removals = [];
  const creations = [];
  const skillDirs = [];
  for (const t of targets) {
    const dir = normalize(skillsDirFor(t, home));
    if (!skillDirs.some((d) => samePath(d.dir, dir))) skillDirs.push({ dir, cli: t.cli });
  }
  const ownsLink = (rec, p) => {
    const t = linkTarget(p);
    return Boolean(rec && t && (samePath(t, rec.target) || (rec.prev && samePath(t, rec.prev))));
  };
  const removeRecorded = (k, rec) => {
    const st = lstatOrNull(rec.path);
    if (!st || !st.isSymbolicLink() || !ownsLink(rec, rec.path)) {
      delete next.links[k];
      return;
    }
    if (held.some((d) => inside(rec.target, d))) return;
    removals.push({
      issue: "drift",
      what: "remove the skill link (the target stays)",
      path: rec.path,
      run: () => {
        if (!ownsLink(rec, rec.path)) throw new Error("it was changed while workflow-tools ran. It was kept");
        removeLink(rec.path);
        delete next.links[k];
      },
    });
  };
  if (uninstall) {
    for (const [k, rec] of Object.entries(state.links)) if (inScope(rec.cli)) removeRecorded(k, rec);
  } else {
    for (const { dir, cli } of skillDirs) {
      for (const s of skills) {
        const dest = path.join(dir, s.name);
        const k = key(dest);
        const rec = state.links[k];
        const st = lstatOrNull(dest);
        const record = { path: dest, cli, target: normalize(s.src) };
        const link = () => {
          if (!fs.existsSync(path.join(s.src, "SKILL.md"))) throw new Error(`${s.src} has no SKILL.md`);
          if (s.external && next.external[s.external.id] !== s.external.commit) throw new Error(`the checkout of ${s.external.id} is not ready`);
        };
        if (!st) {
          creations.push({
            issue: "drift",
            what: `link the ${s.name} skill`,
            path: dest,
            claim: () => {
              next.links[k] = record;
            },
            run: () => {
              try {
                link();
                if (lstatOrNull(dest)) throw new Error("it was created while workflow-tools ran. It was kept");
                makeDirLink(s.src, dest);
              } catch (e) {
                delete next.links[k];
                throw e;
              }
            },
          });
        } else if (st.isSymbolicLink() && samePath(linkTarget(dest) ?? "", s.src)) {
          if (rec) next.links[k] = record;
        } else if (st.isSymbolicLink() && ownsLink(rec, dest)) {
          const old = linkTarget(dest);
          creations.push({
            issue: "drift",
            what: `point the ${s.name} skill link to ${posix(s.src)}`,
            path: dest,
            claim: () => {
              next.links[k] = { ...record, prev: old };
            },
            run: () => {
              try {
                link();
                if (!ownsLink({ target: old }, dest)) throw new Error("it was changed while workflow-tools ran. It was kept");
              } catch (e) {
                if (ownsLink({ target: old }, dest)) next.links[k] = { ...record, target: old };
                else delete next.links[k];
                throw e;
              }
              removeLink(dest);
              makeDirLink(s.src, dest);
              next.links[k] = record;
            },
          });
        } else {
          if (rec) delete next.links[k];
          const where = st.isSymbolicLink() ? `links to ${posix(linkTarget(dest) ?? "?")}` : "exists";
          add({ issue: "conflict", what: `${where} and does not come from workflow-tools, so ${s.name} is not linked here`, path: dest });
        }
      }
      for (const [k, rec] of Object.entries(state.links)) {
        if (!samePath(path.dirname(rec.path), dir)) continue;
        if (skills.some((s) => key(path.join(dir, s.name)) === k)) continue;
        removeRecorded(k, rec);
      }
    }
  }

  const settingsJobs = targets.filter((t) => t.cli === "claude").map((t) => ({ file: path.join(t.dir, "settings.json"), found: true }));
  for (const rec of Object.values(state.settings)) {
    if (!inScope("claude") || settingsJobs.some((j) => samePath(j.file, rec.path))) continue;
    settingsJobs.push({ file: rec.path, found: false });
  }
  for (const job of settingsJobs) {
    const { file } = job;
    const k = key(file);
    const owned = state.settings[k] ?? null;
    const wantHooks = options.hooks && job.found;
    if (options.hooks && !job.found) continue;
    if (!wantHooks && !owned) continue;
    const before = readFileState(file);
    if (before.st && !before.st.isFile()) {
      add({ issue: "conflict", what: "is not a regular file (a link?), left alone", path: file });
      continue;
    }
    if (!before.st && !wantHooks) {
      delete next.settings[k];
      continue;
    }
    const current = loadJson(file, "Claude settings") ?? {};
    try {
      claudeSettings.validate(current);
    } catch (e) {
      add({ issue: "invalid", what: `cannot be read: ${e.message}`, path: file });
      continue;
    }
    const result = wantHooks
      ? claudeSettings.applyManaged(current, owned ?? {}, posix(path.join(repo, "tools", "claude-hooks")))
      : { settings: claudeSettings.removeOwned(current, owned), owned: null };
    const record = (o) => (o ? { path: file, hooks: o.hooks, deny: o.deny } : null);
    if (isDeepStrictEqual(result.settings, current)) {
      if (result.owned) next.settings[k] = record(result.owned);
      else delete next.settings[k];
      continue;
    }
    add({
      issue: "drift",
      what: wantHooks ? "add the hooks and deny rules" : "remove the hooks and deny rules",
      path: file,
      claim: () => {
        next.settings[k] = record(claudeSettings.mergeOwned(owned, result.owned));
      },
      run: (io) => {
        if (before.st) io.backup(file);
        assertUnchanged(file, before);
        writeAtomic(file, `${JSON.stringify(result.settings, null, 2)}\n`);
        if (result.owned) next.settings[k] = record(result.owned);
        else delete next.settings[k];
      },
    });
  }

  actions.push(...removals, ...fetches, ...creations, ...dropExternal);
  return { actions, next, targets, localDir };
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

function takeLock(stateDir) {
  const lock = path.join(stateDir, "lock");
  fs.mkdirSync(stateDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      return { lock, release: () => fs.rmSync(lock, { force: true }) };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const pid = Number(fs.readFileSync(lock, "utf8"));
      if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) return { lock, busy: pid };
      fs.rmSync(lock, { force: true });
    }
  }
  return { lock, busy: "unknown" };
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
    if (lock.busy) {
      out(`Another workflow-tools run (process ${lock.busy}) is changing this home. Wait for it to end. If no run is active, delete ${lock.lock}.`);
      return 2;
    }
  }
  try {
    return execute(ctx, opts, stateFile, out, now);
  } finally {
    lock?.release();
  }
}

function execute(ctx, opts, stateFile, out, now) {
  const { stateDir } = ctx;
  let result;
  try {
    const saved = loadJson(stateFile, "state file") ?? {};
    const state = { ...emptyState(), ...saved, options: { ...emptyState().options, ...(saved.options ?? {}) } };
    result = plan(ctx, state, opts);
  } catch (e) {
    if (e instanceof InvalidInput) {
      out(`invalid: ${e.message}`);
      return 2;
    }
    throw e;
  }
  const { actions, next, targets, localDir } = result;
  const show = (p) => tilde(p, ctx.home);
  out(`workflow-tools at ${posix(ctx.repo)}`);
  out(`local layer: ${fs.existsSync(localDir) ? show(localDir) : "none"}`);
  out(`CLIs found: ${targets.length ? targets.map((t) => `${t.cli} (${show(t.dir)})`).join(", ") : "none"}`);
  const invalid = actions.filter((a) => a.issue === "invalid");
  const drift = actions.filter((a) => a.issue === "drift");
  const conflicts = actions.filter((a) => a.issue === "conflict");
  for (const a of invalid) out(`  invalid   ${show(a.path)}: ${a.what}`);
  if (invalid.length) {
    out("Nothing was changed. Fix the files above, then run again.");
    return 2;
  }
  for (const a of conflicts) out(`  conflict  ${show(a.path)}: ${a.what}`);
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
  const io = {
    backup: (file) => {
      const rel = tilde(file, ctx.home).replace(/^~\//, "").replace(/:/g, "");
      const dest = path.join(stateDir, "backups", stamp, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
    },
  };
  const save = () => writeAtomic(stateFile, `${JSON.stringify(next, null, 2)}\n`);
  save();
  let failed = 0;
  for (const a of drift) {
    try {
      if (a.claim) {
        a.claim();
        save();
      }
      a.run(io);
      out(`  done      ${show(a.path)}: ${a.what}`);
    } catch (e) {
      failed++;
      out(`  failed    ${show(a.path)}: ${a.what}: ${e.message}`);
    }
    save();
  }
  const empty =
    opts.uninstall &&
    !Object.keys(next.files).length &&
    !Object.keys(next.links).length &&
    !Object.keys(next.settings).length &&
    !Object.keys(next.external).length;
  if (empty) fs.rmSync(stateFile, { force: true });
  if (fs.existsSync(path.join(stateDir, "backups", stamp))) {
    out(`Backups of changed files: ${show(path.join(stateDir, "backups", stamp))}`);
  }
  if (failed || conflicts.length) {
    out(`${failed} failed, ${conflicts.length} conflicts left. See the lines above.`);
    return 1;
  }
  out(opts.uninstall ? "Removed." : "Installed.");
  return 0;
}
