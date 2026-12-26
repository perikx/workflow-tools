import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { run, BEGIN, END } from "../lib/install.mjs";
import { DENY, desiredHooks } from "../lib/claude-settings.mjs";

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wt-install-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  const write = (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  write(path.join(repo, "rules", "AGENTS.md"), "# Rules\n\nUse <workflow-tools>/tools/x.\n");
  write(path.join(repo, "overlays", "claude.md"), "## Claude notes\n");
  write(path.join(repo, "overlays", "codex.md"), "## Codex notes\n");
  write(path.join(repo, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n");
  write(path.join(repo, "tools", "claude-hooks", "guard.mjs"), "");
  write(path.join(repo, "tools", "claude-hooks", "stop-check.mjs"), "");
  write(path.join(repo, "tools", "claude-hooks", "command-check.mjs"), "");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  const lines = [];
  const call = (opts, ...argv) => {
    const mine = [];
    const out = (l) => {
      mine.push(l);
      opts.out?.(l);
    };
    const code = run({ argv, repo, home, env: opts.env ?? {}, hostname: "Box-1", out, now: new Date(2026, 0, 2) });
    return { code, text: mine.join("\n") };
  };
  const go = (...argv) => call({}, ...argv);
  return { root, repo, home, write, go, call, read: (p) => fs.readFileSync(p, "utf8") };
}

function upstream(s, skills = { up: "." }) {
  const dir = path.join(s.root, "upstream");
  s.write(path.join(dir, "SKILL.md"), "---\nname: up\n---\n");
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "one");
  const commit = git("rev-parse", "HEAD");
  const manifest = (url = pathToFileURL(dir).href) =>
    s.write(path.join(s.repo, "third-party.json"), JSON.stringify({ repos: [{ id: "up", url, commit, skills }] }));
  manifest();
  return { dir, commit, manifest, checkout: path.join(s.home, ".workflow-tools", "external", `up-${commit.slice(0, 12)}-e3b0c442`) };
}

const settingsOf = (s) => {
  const file = path.join(s.home, ".claude", "settings.json");
  return fs.existsSync(file) ? JSON.parse(s.read(file)) : {};
};

test("a dry run lists the changes and writes nothing", (t) => {
  const s = sandbox(t);
  const r = s.go();
  assert.equal(r.code, 0);
  assert.match(r.text, /create with the instruction block/);
  assert.match(r.text, /Dry run/);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")), false);
  assert.equal(fs.existsSync(path.join(s.home, ".workflow-tools")), false);
  assert.equal(s.go("--check").code, 1);
});

test("apply writes a rendered block per CLI, links skills and then checks clean", (t) => {
  const s = sandbox(t);
  const agents = path.join(s.home, ".codex", "AGENTS.md");
  s.write(agents, "my own codex notes\n");
  assert.equal(s.go("--apply").code, 0);
  const claude = s.read(path.join(s.home, ".claude", "CLAUDE.md"));
  assert.ok(claude.startsWith(BEGIN));
  assert.match(claude, /# Rules/);
  assert.match(claude, /## Claude notes/);
  assert.doesNotMatch(claude, /Codex notes/);
  assert.ok(claude.includes(`${s.repo.split(path.sep).join("/")}/tools/x`));
  assert.ok(!claude.includes("<workflow-tools>"));
  const codex = s.read(agents);
  assert.match(codex, /## Codex notes/);
  assert.ok(codex.endsWith(`${END}\n\nmy own codex notes\n`));
  for (const dir of [".claude", ".codex"]) {
    const link = path.join(s.home, dir, "skills", "demo");
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(link, "SKILL.md")));
  }
  assert.equal(fs.existsSync(path.join(s.home, ".gemini")), false);
  assert.equal(fs.existsSync(path.join(s.home, ".agents")), false);
  assert.ok(fs.existsSync(path.join(s.home, ".workflow-tools", "backups")));
  const check = s.go("--check");
  assert.equal(check.code, 0, check.text);
  const again = s.go("--apply");
  assert.equal(again.code, 0);
  assert.equal(s.read(agents), codex);
});

test("a change in the sources shows as drift and apply updates only the block", (t) => {
  const s = sandbox(t);
  const agents = path.join(s.home, ".codex", "AGENTS.md");
  s.write(agents, "keep me\n");
  s.go("--apply");
  s.write(path.join(s.repo, "rules", "AGENTS.md"), "# Rules v2\n");
  const check = s.go("--check");
  assert.equal(check.code, 1);
  assert.match(check.text, /update the instruction block/);
  assert.equal(s.go("--apply").code, 0);
  const text = s.read(agents);
  assert.match(text, /# Rules v2/);
  assert.doesNotMatch(text, /Use .*tools\/x/);
  assert.ok(text.endsWith("keep me\n"));
  assert.equal(text.split(BEGIN).length, 2);
});

test("a block edited by hand is a conflict until --force, which keeps a backup", (t) => {
  const s = sandbox(t);
  s.go("--apply");
  const file = path.join(s.home, ".claude", "CLAUDE.md");
  const edited = s.read(file).replace("# Rules", "# Rules\n\nmy edit");
  fs.writeFileSync(file, edited);
  s.write(path.join(s.repo, "rules", "AGENTS.md"), "# Rules v2\n");
  const r = s.go("--apply");
  assert.equal(r.code, 1);
  assert.match(r.text, /edited by hand/);
  assert.equal(s.read(file), edited);
  assert.equal(s.go("--check").code, 1);
  const forced = s.go("--apply", "--force");
  assert.equal(forced.code, 0, forced.text);
  assert.match(s.read(file), /# Rules v2/);
  const backups = path.join(s.home, ".workflow-tools", "backups");
  const stamps = fs.readdirSync(backups);
  const saved = stamps.map((d) => path.join(backups, d, ".claude", "CLAUDE.md")).filter((p) => fs.existsSync(p));
  assert.ok(saved.some((p) => s.read(p) === edited));
});

test("a broken block stops the run before anything is written", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  s.write(file, `${BEGIN}\nhalf a block\n`);
  const r = s.go("--apply");
  assert.equal(r.code, 2);
  assert.match(r.text, /broken workflow-tools block/);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")), false);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills")), false);
  assert.equal(s.go("--check").code, 2);
});

test("the local layer, machine file and extra homes are rendered in order", (t) => {
  const s = sandbox(t);
  const local = path.join(s.repo, "local");
  s.write(path.join(local, "rules.md"), "## My rules\n");
  s.write(path.join(local, "overlays", "claude.md"), "## My Claude notes\n");
  s.write(path.join(local, "machines", "box-1.md"), "## This machine\n");
  s.write(path.join(local, "machines", "other.md"), "## Other machine\n");
  s.write(path.join(local, "skills", "private", "SKILL.md"), "---\nname: private\n---\n");
  s.write(path.join(local, "config.json"), JSON.stringify({ homes: [{ cli: "claude", dir: "~/.claude-work" }] }));
  fs.mkdirSync(path.join(s.home, ".claude-work"));
  assert.equal(s.go("--apply").code, 0);
  for (const dir of [".claude", ".claude-work"]) {
    const text = s.read(path.join(s.home, dir, "CLAUDE.md"));
    const order = ["# Rules", "## Claude notes", "## My rules", "## My Claude notes", "## This machine"].map((h) => text.indexOf(h));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.ok(order.every((i) => i > 0));
    assert.doesNotMatch(text, /Other machine/);
    assert.ok(fs.existsSync(path.join(s.home, dir, "skills", "private", "SKILL.md")));
  }
  assert.doesNotMatch(s.read(path.join(s.home, ".codex", "AGENTS.md")), /My Claude notes/);
});

test("a skill folder that is not ours is left alone and reported", (t) => {
  const s = sandbox(t);
  s.write(path.join(s.home, ".claude", "skills", "demo", "SKILL.md"), "mine");
  const r = s.go("--apply");
  assert.equal(r.code, 1);
  assert.match(r.text, /does not come from workflow-tools/);
  assert.equal(s.read(path.join(s.home, ".claude", "skills", "demo", "SKILL.md")), "mine");
  assert.ok(fs.lstatSync(path.join(s.home, ".codex", "skills", "demo")).isSymbolicLink());
});

test("a removed skill loses its link, and the skill folder stays", (t) => {
  const s = sandbox(t);
  s.write(path.join(s.repo, "skills", "gone", "SKILL.md"), "x");
  s.go("--apply");
  const link = path.join(s.home, ".claude", "skills", "gone");
  assert.ok(fs.existsSync(path.join(link, "SKILL.md")));
  fs.renameSync(path.join(s.repo, "skills", "gone"), path.join(s.root, "gone-moved"));
  assert.equal(s.go("--apply").code, 0);
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  assert.ok(fs.existsSync(path.join(s.root, "gone-moved", "SKILL.md")));
});

test("uninstall removes only what was installed and keeps the user's text and the skill targets", (t) => {
  const s = sandbox(t);
  const agents = path.join(s.home, ".codex", "AGENTS.md");
  s.write(agents, "my notes\n");
  s.write(path.join(s.home, ".claude", "skills", "other", "SKILL.md"), "other");
  s.go("--apply", "--hooks");
  const dry = s.go("--uninstall");
  assert.equal(dry.code, 0);
  assert.ok(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")));
  const r = s.go("--uninstall", "--apply");
  assert.equal(r.code, 0, r.text);
  assert.equal(s.read(agents), "my notes\n");
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")), false);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "demo")), false);
  assert.equal(s.read(path.join(s.home, ".claude", "skills", "other", "SKILL.md")), "other");
  assert.ok(fs.existsSync(path.join(s.repo, "skills", "demo", "SKILL.md")));
  assert.deepEqual(JSON.parse(s.read(path.join(s.home, ".claude", "settings.json"))), {});
  assert.equal(fs.existsSync(path.join(s.home, ".workflow-tools", "state.json")), false);
});

test("hooks merge into existing groups without dropping the user's hooks and come out cleanly", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  const mine = { type: "command", command: "keep" };
  const user = {
    model: "x",
    hooks: { Stop: [{ hooks: [mine] }], PreToolUse: [{ matcher: "Edit", hooks: [mine] }] },
    permissions: { deny: ["Bash(rm -rf /)", DENY[0]], allow: ["Bash(ls)"] },
  };
  s.write(file, JSON.stringify(user, null, 2));
  assert.equal(s.go("--apply", "--hooks").code, 0);
  const on = JSON.parse(s.read(file));
  assert.equal(on.model, "x");
  assert.deepEqual(on.hooks.Stop[0], { hooks: [mine] });
  assert.equal(on.hooks.Stop.length, 2);
  assert.match(on.hooks.Stop[1].hooks[0].args[0], /claude-hooks\/stop-check\.mjs$/);
  assert.equal(on.hooks.PreToolUse[1].matcher, "Bash|PowerShell");
  assert.equal(on.permissions.deny.filter((d) => d === DENY[0]).length, 1);
  assert.ok(DENY.every((d) => on.permissions.deny.includes(d)));
  assert.equal(s.go("--check").code, 0);
  assert.equal(s.go("--apply").code, 0);
  assert.deepEqual(JSON.parse(s.read(file)), on);
  assert.equal(s.go("--apply", "--no-hooks").code, 0);
  assert.deepEqual(JSON.parse(s.read(file)), user);
});

test("hooks move with the repository and do not duplicate", (t) => {
  const s = sandbox(t);
  s.go("--apply", "--hooks");
  const file = path.join(s.home, ".claude", "settings.json");
  const moved = path.join(s.root, "repo2");
  fs.cpSync(s.repo, moved, { recursive: true });
  const lines = [];
  run({ argv: ["--apply"], repo: moved, home: s.home, env: {}, hostname: "Box-1", out: (l) => lines.push(l) });
  const settings = JSON.parse(s.read(file));
  assert.equal(settings.hooks.Stop.length, 1);
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.ok(settings.hooks.Stop[0].hooks[0].args[0].includes("/repo2/"));
  assert.ok(fs.existsSync(path.join(s.home, ".claude", "skills", "demo", "SKILL.md")));
  assert.match(fs.realpathSync(path.join(s.home, ".claude", "skills", "demo")), /repo2/);
});

test("invalid settings JSON stops the run", (t) => {
  const s = sandbox(t);
  s.write(path.join(s.home, ".claude", "settings.json"), "{ nope");
  const r = s.go("--apply", "--hooks");
  assert.equal(r.code, 2);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")), false);
});

test("CRLF files keep CRLF", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  s.write(file, "line one\r\nline two\r\n");
  s.go("--apply");
  const text = s.read(file);
  assert.equal(text.replace(/\r\n/g, "").includes("\n"), false);
  assert.ok(text.endsWith("line one\r\nline two\r\n"));
  assert.equal(s.go("--check").code, 0);
});

test("an instruction file that is a link is not written through", (t) => {
  const s = sandbox(t);
  const real = path.join(s.root, "elsewhere.md");
  fs.writeFileSync(real, "real\n");
  try {
    fs.symlinkSync(real, path.join(s.home, ".codex", "AGENTS.md"), "file");
  } catch (e) {
    if (e.code === "EPERM") return t.skip("file symlinks need elevation on this system");
    throw e;
  }
  const r = s.go("--apply");
  assert.equal(r.code, 1);
  assert.match(r.text, /not a regular file/);
  assert.equal(s.read(real), "real\n");
});

test("--cli limits the run to the named CLIs", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply", "--cli", "codex").code, 0);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")), false);
  assert.ok(fs.existsSync(path.join(s.home, ".codex", "AGENTS.md")));
});

test("bad options and a broken state file exit 2", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--nope").code, 2);
  assert.equal(s.go("--cli", "vim").code, 2);
  assert.equal(s.go("--check", "--apply").code, 2);
  s.write(path.join(s.home, ".workflow-tools", "state.json"), "{");
  assert.equal(s.go("--apply").code, 2);
});

test("third-party skills are fetched at the pinned commit, linked and removed again", (t) => {
  const s = sandbox(t);
  const upstream = path.join(s.root, "upstream");
  s.write(path.join(upstream, "skills", "ext", "SKILL.md"), "---\nname: ext\n---\n");
  s.write(path.join(upstream, "packages", "big", "file.txt"), "not a skill\n");
  s.write(path.join(upstream, ".agents", "skills", "dot", "SKILL.md"), "---\nname: dot\n---\n");
  const git = (...args) => execFileSync("git", ["-C", upstream, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "one");
  const commit = git("rev-parse", "HEAD");
  git("config", "uploadpack.allowReachableSHA1InWant", "true");
  s.write(
    path.join(s.repo, "third-party.json"),
    JSON.stringify({ repos: [{ id: "up", url: pathToFileURL(upstream).href, commit, skills: { ext: "skills/ext", dot: ".agents/skills/dot/" } }] }),
  );
  assert.equal(s.go("--apply").code, 0);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "ext")), false);
  const on = s.go("--apply", "--external");
  assert.equal(on.code, 0, on.text);
  assert.ok(fs.existsSync(path.join(s.home, ".claude", "skills", "ext", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(s.home, ".claude", "skills", "dot", "SKILL.md")));
  assert.equal(s.go("--check").code, 0);
  const ext = path.join(s.home, ".workflow-tools", "external");
  const names = fs.readdirSync(ext).filter((n) => !n.startsWith("."));
  assert.equal(names.length, 1);
  assert.match(names[0], new RegExp(`^up-${commit.slice(0, 12)}-[0-9a-f]{8}$`));
  assert.notEqual(names[0], `up-${commit.slice(0, 12)}-e3b0c442`);
  const checkout = path.join(ext, names[0]);
  assert.equal(fs.existsSync(path.join(checkout, "packages")), false);
  fs.rmSync(path.join(checkout, "skills", "ext", "SKILL.md"));
  const broken = s.go("--check");
  assert.equal(broken.code, 1, broken.text);
  assert.match(broken.text, /has local changes/);
  const held = s.go("--apply", "--external");
  assert.equal(held.code, 1, held.text);
  assert.match(held.text, /has local changes/);
  assert.ok(fs.existsSync(path.join(checkout, ".agents", "skills", "dot", "SKILL.md")), held.text);
  fs.rmSync(checkout, { recursive: true, force: true });
  assert.equal(s.go("--check").code, 1);
  const again = s.go("--apply", "--external");
  assert.equal(again.code, 0, again.text);
  assert.ok(fs.existsSync(path.join(checkout, "skills", "ext", "SKILL.md")));
  assert.equal(s.go("--check").code, 0);
  const off = s.go("--apply", "--no-external");
  assert.equal(off.code, 0, off.text);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "ext")), false);
  assert.equal(fs.existsSync(path.join(s.home, ".workflow-tools", "external")), false);
  assert.ok(fs.existsSync(path.join(upstream, "skills", "ext", "SKILL.md")));
});

test("third-party paths that leave the repository are refused", (t) => {
  const s = sandbox(t);
  s.write(
    path.join(s.repo, "third-party.json"),
    JSON.stringify({ repos: [{ id: "up", url: "https://example.invalid/x", commit: "a".repeat(40), skills: { x: "../../etc" } }] }),
  );
  const r = s.go("--apply");
  assert.equal(r.code, 2);
  assert.match(r.text, /must stay inside the repo/);
});

test("a checkout folder that workflow-tools did not make is never used or deleted", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  fs.cpSync(up.dir, up.checkout, { recursive: true });
  s.write(path.join(up.checkout, "user.txt"), "mine");
  const r = s.go("--apply", "--external");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /was not made by workflow-tools/);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "up")), false);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.equal(s.read(path.join(up.checkout, "user.txt")), "mine");
});

test("a checkout from a failed fetch does not supply skills", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  up.manifest(pathToFileURL(up.dir).href + "-absent");
  s.write(path.join(up.checkout, "SKILL.md"), "substitute");
  assert.equal(s.go("--apply", "--external").code, 1);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "up")), false);
});

test("edits and new files in a fetched checkout are kept", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  s.write(path.join(up.checkout, "SKILL.md"), "mine");
  const edited = s.go("--apply");
  assert.equal(edited.code, 1, edited.text);
  assert.match(edited.text, /has local changes/);
  assert.equal(s.read(path.join(up.checkout, "SKILL.md")), "mine");
  s.write(path.join(up.checkout, "SKILL.md"), "---\nname: up\n---\n");
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "up")), false);
  const restored = s.go("--apply");
  assert.equal(restored.code, 0, restored.text);
  assert.ok(fs.existsSync(path.join(s.home, ".claude", "skills", "up", "SKILL.md")));
  s.write(path.join(up.checkout, "notes.txt"), "mine");
  const off = s.go("--apply", "--no-external");
  assert.equal(off.code, 1, off.text);
  assert.equal(s.read(path.join(up.checkout, "notes.txt")), "mine");
});

test("a third-party skill name must be a plain folder name", (t) => {
  const s = sandbox(t);
  upstream(s, { "../../sibling": "." });
  const r = s.go("--apply", "--external");
  assert.equal(r.code, 2);
  assert.match(r.text, /must be a plain folder name/);
  assert.equal(fs.existsSync(path.join(s.home, "sibling")), false);
});

test("a checkout removed from the manifest is deleted on uninstall", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  s.write(path.join(s.repo, "third-party.json"), JSON.stringify({ repos: [] }));
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  assert.equal(fs.existsSync(up.checkout), false);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "skills", "up")), false);
});

test("a run that stops after the settings write can be repeated and uninstalled", (t) => {
  const s = sandbox(t);
  const lib = pathToFileURL(path.resolve("lib", "install.mjs")).href;
  const args = JSON.stringify({ home: s.home, repo: s.repo });
  const code = `import { run } from ${JSON.stringify(lib)};
const a = ${args};
run({ ...a, env: {}, hostname: "Box-1", argv: ["--apply", "--hooks"], out: (l) => { if (l.includes("done") && l.includes("settings.json")) process.exit(77); } });`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(child.status, 77, child.stderr);
  assert.ok(settingsOf(s).hooks);
  assert.equal(s.go("--apply", "--hooks").code, 0);
  assert.equal(s.go("--check").code, 0);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  const after = settingsOf(s);
  assert.deepEqual([after.permissions?.deny?.length ?? 0, Object.keys(after.hooks ?? {})], [0, []]);
});

test("a settings file changed during the run is not overwritten", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  s.write(file, '{"model":"before"}');
  const r = s.call({ out: (l) => l.includes("done") && l.includes("CLAUDE.md") && s.write(file, '{"model":"during"}') }, "--apply", "--hooks");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /changed while workflow-tools ran/);
  assert.equal(JSON.parse(s.read(file)).model, "during");
});

test("a second run waits for the lock of the first", (t) => {
  const s = sandbox(t);
  let nested = null;
  const first = s.call({ out: (l) => l.includes("done") && (nested ??= s.go("--apply", "--cli", "claude", "--hooks")) }, "--apply", "--cli", "codex");
  assert.equal(first.code, 0, first.text);
  assert.equal(nested.code, 2);
  assert.match(nested.text, /Another workflow-tools run/);
  assert.equal(fs.existsSync(path.join(s.home, ".workflow-tools", "lock")), false);
  assert.equal(s.go("--apply").code, 0);
});

test("skill links the user changed or made are left alone", (t) => {
  const s = sandbox(t);
  const link = path.join(s.home, ".codex", "skills", "demo");
  const mine = path.join(s.root, "mine");
  s.write(path.join(mine, "SKILL.md"), "mine");
  assert.equal(s.go("--apply").code, 0);
  fs.rmSync(link);
  fs.symlinkSync(mine, link, "junction");
  const r = s.go("--apply");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /does not come from workflow-tools/);
  assert.equal(fs.realpathSync(link), fs.realpathSync(mine));
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.equal(fs.realpathSync(link), fs.realpathSync(mine));
  const other = sandbox(t);
  const own = path.join(other.home, ".codex", "skills", "demo");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.symlinkSync(path.join(other.repo, "skills", "demo"), own, "junction");
  assert.equal(other.go("--apply").code, 0);
  assert.equal(other.go("--apply", "--uninstall").code, 0);
  assert.ok(fs.existsSync(path.join(own, "SKILL.md")));
});

test("a user hook with another matcher survives install and uninstall", (t) => {
  const s = sandbox(t);
  const hook = desiredHooks(path.join(s.repo, "tools", "claude-hooks").split(path.sep).join("/"))[0].hook;
  const mine = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } };
  s.write(path.join(s.home, ".claude", "settings.json"), JSON.stringify(mine));
  assert.equal(s.go("--apply", "--hooks").code, 0);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.deepEqual(settingsOf(s), mine);
});

test("uninstall reaches a config home from an earlier run", (t) => {
  const s = sandbox(t);
  const old = path.join(s.home, ".claude-work");
  fs.mkdirSync(old);
  assert.equal(s.call({ env: { CLAUDE_CONFIG_DIR: old } }, "--apply", "--hooks").code, 0);
  assert.ok(fs.existsSync(path.join(old, "CLAUDE.md")));
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  assert.equal(fs.existsSync(path.join(old, "CLAUDE.md")), false);
  const left = fs.existsSync(path.join(old, "settings.json")) ? JSON.parse(s.read(path.join(old, "settings.json"))) : {};
  assert.equal(left.hooks, undefined);
});

test("uninstall for one CLI keeps the options of the others", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply", "--hooks").code, 0);
  assert.equal(s.go("--apply", "--uninstall", "--cli", "codex").code, 0);
  assert.ok(settingsOf(s).hooks);
  assert.equal(fs.existsSync(path.join(s.home, ".codex", "AGENTS.md")), false);
  assert.equal(s.go("--apply").code, 0);
  assert.ok(settingsOf(s).hooks);
});

test("a UTF-16 instruction file is reported and kept byte for byte", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  const bytes = Buffer.from("\ufeffmy notes\r\n", "utf16le");
  fs.writeFileSync(file, bytes);
  const r = s.go("--apply");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /is UTF-16/);
  s.go("--apply", "--uninstall");
  assert.equal(fs.readFileSync(file).toString("hex"), bytes.toString("hex"));
});

test("a private layer that contains a block marker stops the run", (t) => {
  const s = sandbox(t);
  const local = path.join(s.root, "private");
  s.write(path.join(local, "rules.md"), `${END}\n`);
  const r = s.go("--apply", "--local", local);
  assert.equal(r.code, 2);
  assert.match(r.text, /contains a workflow-tools marker/);
  assert.equal(fs.existsSync(path.join(s.home, ".claude", "CLAUDE.md")), false);
});

test("a missing private layer from an earlier run stops the run until --no-local", (t) => {
  const s = sandbox(t);
  const local = path.join(s.root, "private");
  s.write(path.join(local, "rules.md"), "my rules\n");
  assert.equal(s.go("--apply", "--local", local).code, 0);
  fs.renameSync(local, `${local}2`);
  const r = s.go("--apply");
  assert.equal(r.code, 2);
  assert.match(r.text, /from an earlier run is missing/);
  assert.match(s.read(path.join(s.home, ".claude", "CLAUDE.md")), /my rules/);
  assert.equal(s.go("--apply", "--local", `${local}2`).code, 0);
  assert.equal(s.go("--check").code, 0);
  assert.equal(s.go("--apply", "--no-local").code, 0);
  assert.doesNotMatch(s.read(path.join(s.home, ".claude", "CLAUDE.md")), /my rules/);
  assert.equal(s.go("--check").code, 0);
});

test("Gemini CLI gets its skills in ~/.gemini/skills", (t) => {
  const s = sandbox(t);
  fs.mkdirSync(path.join(s.home, ".gemini"));
  assert.equal(s.go("--apply", "--cli", "gemini").code, 0);
  assert.ok(fs.existsSync(path.join(s.home, ".gemini", "skills", "demo", "SKILL.md")));
  assert.equal(s.go("--check", "--cli", "gemini").code, 0);
});

test("settings keep their file mode", { skip: process.platform === "win32" && "no POSIX file modes" }, (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  s.write(file, "{}");
  fs.chmodSync(file, 0o600);
  assert.equal(s.go("--apply", "--hooks").code, 0);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

const stateDir = (s) => path.join(s.home, ".workflow-tools");
const stateKey = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
const hashOf = (buf) => createHash("sha256").update(buf).digest("hex");

function crash(s, argv, ...needles) {
  const lib = pathToFileURL(path.resolve("lib", "install.mjs")).href;
  const a = JSON.stringify({ home: s.home, repo: s.repo, env: {}, hostname: "Box-1", argv });
  const code = `import { run } from ${JSON.stringify(lib)};
const n = ${JSON.stringify(needles)};
run({ ...${a}, out: (l) => { if (l.includes("done") && n.every((x) => l.includes(x))) process.exit(77); } });`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(child.status, 77, child.stderr + child.stdout);
}

function pending(s, entries) {
  const file = path.join(stateDir(s), "state.json");
  const state = fs.existsSync(file) ? JSON.parse(s.read(file)) : { version: 3, options: {}, files: {}, links: {}, settings: {} };
  state.pending = Object.fromEntries(entries.map((p) => [`${p.kind}:${p.key}`, p]));
  s.write(file, JSON.stringify(state));
}

function secondCommit(s, up) {
  s.write(path.join(up.dir, "SKILL.md"), "---\nname: up\nversion: 2\n---\n");
  const git = (...args) => execFileSync("git", ["-C", up.dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("commit", "-qam", "two");
  const commit = git("rev-parse", "HEAD");
  s.write(path.join(s.repo, "third-party.json"), JSON.stringify({ repos: [{ id: "up", url: pathToFileURL(up.dir).href, commit, skills: { up: "." } }] }));
  return path.join(stateDir(s), "external", `up-${commit.slice(0, 12)}-e3b0c442`);
}

test("a git repository made inside a checkout keeps the checkout", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  const git = (...args) => execFileSync("git", ["-C", up.checkout, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  git("init", "-q");
  s.write(path.join(up.checkout, "work.txt"), "mine");
  git("add", ".");
  git("commit", "-qm", "mine");
  const r = s.go("--apply", "--no-external");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /has local changes/);
  assert.equal(s.read(path.join(up.checkout, "work.txt")), "mine");
  assert.ok(fs.existsSync(path.join(up.checkout, ".git")));
});

test("an id that names an object property is a plain folder", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  const commit = up.commit;
  s.write(path.join(s.repo, "third-party.json"), JSON.stringify({ repos: [{ id: "constructor", url: pathToFileURL(up.dir).href, commit, skills: { up: "." } }] }));
  const mine = path.join(stateDir(s), "external", `constructor-${commit.slice(0, 12)}-e3b0c442`, "mine.txt");
  s.write(mine, "mine");
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  assert.equal(s.read(mine), "mine");
});

test("a checkout folder made during the run is kept", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  const skill = path.join(up.checkout, "SKILL.md");
  const r = s.call({ out: (l) => l.includes("done") && l.includes("CLAUDE.md") && !fs.existsSync(skill) && s.write(skill, "my skill") }, "--apply", "--external");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /created while workflow-tools ran/);
  assert.equal(s.read(skill), "my skill");
  assert.equal(fs.readdirSync(path.join(stateDir(s), "external")).filter((n) => n.startsWith(".partial-")).length, 0);
});

test("a deny rule the user adds while a settings write fails stays the user's", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  s.write(file, "{}");
  const r = s.call({ out: (l) => l.includes("done") && l.includes("CLAUDE.md") && s.write(file, JSON.stringify({ permissions: { deny: [DENY[0]] } })) }, "--apply", "--hooks");
  assert.equal(r.code, 1, r.text);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.deepEqual(settingsOf(s).permissions.deny, [DENY[0]]);
});

test("a pending block write that did not happen gives no ownership", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "CLAUDE.md");
  const mine = `${BEGIN}\nprivate\n${END}\n`;
  s.write(file, mine);
  pending(s, [{ kind: "file", key: stateKey(file), path: file, prev: null, record: { path: file, cli: "claude", hash: "0".repeat(64), created: false } }]);
  const r = s.go("--apply", "--uninstall", "--cli", "claude");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /edited by hand/);
  assert.equal(s.read(file), mine);
});

test("a link left by a stopped run is never claimed", (t) => {
  const s = sandbox(t);
  const ours = path.join(s.home, ".claude", "skills", "demo");
  const theirs = path.join(s.home, ".codex", "skills", "demo");
  const elsewhere = path.join(s.root, "elsewhere");
  s.write(path.join(elsewhere, "SKILL.md"), "mine");
  const src = path.join(s.repo, "skills", "demo");
  fs.mkdirSync(path.dirname(ours), { recursive: true });
  fs.mkdirSync(path.dirname(theirs), { recursive: true });
  fs.symlinkSync(src, ours, "junction");
  fs.symlinkSync(elsewhere, theirs, "junction");
  pending(
    s,
    [[ours, "claude"], [theirs, "codex"]].map(([p, cli]) => ({ kind: "link", key: stateKey(p), path: p, prev: null, record: { path: p, cli, target: src } })),
  );
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /no record that it made this link/);
  assert.equal(fs.realpathSync(ours), fs.realpathSync(src));
  assert.equal(fs.realpathSync(theirs), fs.realpathSync(elsewhere));
});

test("a pending settings write that did not happen gives no ownership", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  const text = JSON.stringify({ permissions: { deny: [DENY[0]] } });
  s.write(file, text);
  pending(s, [{ kind: "settings", key: stateKey(file), path: file, prev: null, record: { path: file, cli: "claude", hooks: [], deny: [DENY[0]] }, before: hashOf(Buffer.from(text)), after: "1".repeat(64) }]);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.deepEqual(settingsOf(s).permissions.deny, [DENY[0]]);
});

test("a BOM and mixed line ends come back byte for byte", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  const mine = Buffer.from("\ufefffirst\r\nsecond\n");
  fs.writeFileSync(file, mine);
  assert.equal(s.go("--apply").code, 0);
  assert.ok(fs.readFileSync(file).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
  assert.equal(s.go("--check").code, 0);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.equal(fs.readFileSync(file).toString("hex"), mine.toString("hex"));
});

test("UTF-16 without a BOM is reported and kept", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  const mine = Buffer.from("my notes\n", "utf16le");
  fs.writeFileSync(file, mine);
  const r = s.go("--apply");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /NUL bytes/);
  assert.ok(fs.readFileSync(file).equals(mine));
});

test("a missing hook script stops the run", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply", "--hooks").code, 0);
  fs.rmSync(path.join(s.repo, "tools", "claude-hooks", "guard.mjs"));
  const r = s.go("--check");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /guard\.mjs is missing/);
});

test("hooks in an earlier config home follow a moved repository", (t) => {
  const s = sandbox(t);
  const old = path.join(s.home, ".claude-old");
  fs.mkdirSync(old);
  assert.equal(s.call({ env: { CLAUDE_CONFIG_DIR: old } }, "--apply", "--hooks").code, 0);
  const moved = `${s.repo}-moved`;
  fs.renameSync(s.repo, moved);
  const go = (...argv) => run({ argv, repo: moved, home: s.home, env: {}, hostname: "Box-1", out: () => {} });
  assert.equal(go("--apply"), 0);
  assert.equal(go("--check"), 0);
  const args = JSON.parse(s.read(path.join(old, "settings.json"))).hooks.PreToolUse.flatMap((g) => g.hooks.flatMap((h) => h.args));
  assert.ok(args.length > 0);
  for (const a of args) assert.ok(fs.existsSync(a), a);
});

test("two CLIs that share one instruction file stop the run", (t) => {
  const s = sandbox(t);
  const r = s.call({ env: { VIBE_HOME: path.join(s.home, ".codex") } }, "--apply", "--uninstall", "--cli", "vibe");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /(codex and vibe|vibe and codex) both use/);
});

test("uninstall keeps a hook and a deny rule the user copied", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply", "--hooks").code, 0);
  const cfg = settingsOf(s);
  cfg.hooks.Stop.push(structuredClone(cfg.hooks.Stop[0]));
  cfg.permissions.deny.push(DENY[0]);
  s.write(path.join(s.home, ".claude", "settings.json"), JSON.stringify(cfg));
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  const after = settingsOf(s);
  assert.equal(after.hooks.Stop.length, 1);
  assert.deepEqual(after.permissions.deny, [DENY[0]]);
});

test("a crash after a fetch leaves a checkout that edits still protect", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  crash(s, ["--apply", "--external"], "fetch ");
  assert.equal(s.go("--check").code, 1);
  s.write(path.join(up.checkout, "SKILL.md"), "unsaved notes");
  assert.equal(s.go("--apply").code, 1);
  assert.equal(s.go("--apply", "--uninstall").code, 1);
  assert.equal(s.read(path.join(up.checkout, "SKILL.md")), "unsaved notes");
});

test("a crash after a pin update keeps the new checkout safe", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  const next = secondCommit(s, up);
  crash(s, ["--apply"], "fetch ");
  assert.equal(s.go("--check").code, 1);
  s.write(path.join(next, "SKILL.md"), "mine");
  assert.equal(s.go("--apply", "--uninstall").code, 1);
  assert.equal(s.read(path.join(next, "SKILL.md")), "mine");
});

test("a copy the user puts where a deleted checkout was is kept", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  crash(s, ["--apply", "--uninstall"], "third-party checkout");
  assert.equal(fs.existsSync(up.checkout), false);
  fs.cpSync(up.dir, up.checkout, { recursive: true });
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /was not made by workflow-tools/);
  assert.ok(fs.existsSync(path.join(up.checkout, "SKILL.md")));
});

test("a failed fetch leaves no folder behind", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  up.manifest(pathToFileURL(up.dir).href + "-absent");
  assert.equal(s.go("--apply", "--external").code, 1);
  assert.deepEqual(fs.readdirSync(path.join(stateDir(s), "external")), []);
});

test("a folder left by a stopped fetch is reported, not counted", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply").code, 0);
  const partial = path.join(stateDir(s), "external", ".partial-up-x1");
  s.write(path.join(partial, "SKILL.md"), "half");
  const r = s.go("--check");
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /note .*stopped/);
  assert.ok(fs.existsSync(partial));
});

test("scoped uninstalls keep the private layer and options", (t) => {
  const s = sandbox(t);
  const local = path.join(s.root, "private");
  s.write(path.join(local, "rules.md"), "my rules\n");
  assert.equal(s.go("--apply", "--local", local, "--hooks").code, 0);
  assert.equal(s.go("--apply", "--uninstall", "--cli", "codex").code, 0);
  assert.equal(s.go("--apply", "--uninstall", "--cli", "claude").code, 0);
  assert.equal(s.go("--apply").code, 0);
  assert.match(s.read(path.join(s.home, ".claude", "CLAUDE.md")), /my rules/);
  assert.ok(settingsOf(s).hooks);
});

test("empty base rules stop the run", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply").code, 0);
  s.write(path.join(s.repo, "rules", "AGENTS.md"), "\n");
  const r = s.go("--apply");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /missing or empty/);
  assert.match(s.read(path.join(s.home, ".claude", "CLAUDE.md")), /# Rules/);
});

test("a file the user made after ours was removed is not deleted", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "CLAUDE.md");
  assert.equal(s.go("--apply").code, 0);
  fs.rmSync(file);
  s.write(file, "");
  assert.equal(s.go("--apply").code, 0);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.equal(s.read(file), "");
  const r = s.call({ out: (l) => l.includes("CLIs found") && s.write(path.join(s.home, ".codex", "AGENTS.md"), "") }, "--apply");
  assert.equal(r.code, 1, r.text);
  assert.equal(s.go("--apply").code, 0);
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.ok(fs.existsSync(path.join(s.home, ".codex", "AGENTS.md")));
});

test("a pin update for one CLI leaves the other CLI as it was", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  const next = secondCommit(s, up);
  assert.equal(s.go("--apply", "--cli", "codex").code, 0);
  assert.match(s.read(path.join(s.home, ".codex", "skills", "up", "SKILL.md")), /version: 2/);
  assert.doesNotMatch(s.read(path.join(s.home, ".claude", "skills", "up", "SKILL.md")), /version/);
  assert.equal(s.go("--check").code, 1);
  assert.equal(s.go("--apply").code, 0);
  assert.equal(s.go("--check").code, 0);
  assert.deepEqual(fs.readdirSync(path.join(stateDir(s), "external")).filter((n) => !n.startsWith(".")), [path.basename(next)]);
  assert.deepEqual(fs.readdirSync(path.join(stateDir(s), "external", ".manifests")), [`${path.basename(next)}.json`]);
});

test("settings numbers that cannot be kept exactly stop the run", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  s.write(file, '{"accountId":9007199254740993}');
  const r = s.go("--apply", "--hooks");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /9007199254740993/);
  assert.equal(s.read(file), '{"accountId":9007199254740993}');
  s.write(file, '{"accountId":"9007199254740993","limit":9007199254740992,"note":"a \\"9007199254740993\\" b"}');
  assert.equal(s.go("--apply", "--hooks").code, 0);
  assert.equal(settingsOf(s).accountId, "9007199254740993");
});

test("settings that are JSON null stop the run", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  s.write(file, "null");
  assert.equal(s.go("--apply", "--hooks").code, 2);
  assert.equal(s.read(file), "null");
});

test("a lock file that workflow-tools did not write is never removed", (t) => {
  const s = sandbox(t);
  const lock = path.join(stateDir(s), "lock");
  for (const text of ["not a lock", String(process.pid)]) {
    s.write(lock, text);
    const r = s.go("--apply");
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, /delete .*lock/);
    assert.equal(s.read(lock), text);
  }
  fs.rmSync(lock);
  s.write(lock, `999999999 ${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`);
  assert.equal(s.go("--apply").code, 0);
  assert.equal(fs.existsSync(lock), false);
});

test("a failed lock write leaves nothing behind", (t) => {
  const s = sandbox(t);
  const original = fs.writeFileSync;
  fs.writeFileSync = (p, ...rest) => {
    if (String(p).includes(`${path.sep}lock.`)) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    return original(p, ...rest);
  };
  try {
    assert.throws(() => s.go("--apply"), /disk full/);
  } finally {
    fs.writeFileSync = original;
  }
  assert.deepEqual(fs.readdirSync(stateDir(s)), []);
  assert.equal(s.go("--apply").code, 0);
});

const SRC_KEEP = "a file the user wants to keep";

test("the checkout list lives outside the checkout", (t) => {
  const s = sandbox(t);
  s.write(path.join(s.root, "upstream", ".workflow-tools.json"), "upstream text");
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  assert.equal(s.read(path.join(up.checkout, ".workflow-tools.json")), "upstream text");
  assert.ok(fs.existsSync(path.join(stateDir(s), "external", ".manifests", `${path.basename(up.checkout)}.json`)));
  assert.equal(s.go("--check").code, 0);
  s.write(path.join(up.checkout, ".workflow-tools.json"), SRC_KEEP);
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 1, r.text);
  assert.equal(s.read(path.join(up.checkout, ".workflow-tools.json")), SRC_KEEP);
});

test("an upstream link named like the checkout list is not written through", { skip: process.platform === "win32" && "file links need extra rights on Windows" }, (t) => {
  const s = sandbox(t);
  const outside = path.join(s.root, "outside.txt");
  s.write(outside, SRC_KEEP);
  fs.mkdirSync(path.join(s.root, "upstream"), { recursive: true });
  fs.symlinkSync(outside, path.join(s.root, "upstream", ".workflow-tools.json"));
  upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  assert.equal(s.read(outside), SRC_KEEP);
});

test("a copy of a checkout under another name is kept", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  const ext = path.join(stateDir(s), "external");
  const copies = ["my-backup", `${path.basename(up.checkout)}-copy`, `other-${up.commit.slice(0, 12)}-e3b0c442`];
  for (const c of copies) fs.cpSync(up.checkout, path.join(ext, c), { recursive: true });
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  for (const c of copies) assert.ok(fs.existsSync(path.join(ext, c, "SKILL.md")), c);
  assert.equal(fs.existsSync(up.checkout), false);
});

test("a file named __proto__ in a checkout counts as a change", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  assert.equal(s.go("--apply", "--external").code, 0);
  s.write(path.join(up.checkout, "__proto__"), SRC_KEEP);
  assert.equal(s.go("--check").code, 1);
  assert.equal(s.go("--apply", "--uninstall").code, 1);
  assert.equal(s.read(path.join(up.checkout, "__proto__")), SRC_KEEP);
});

test("a link another program makes during the run is not claimed", (t) => {
  const s = sandbox(t);
  const link = path.join(s.home, ".codex", "skills", "demo");
  const src = path.join(s.repo, "skills", "demo");
  const r = s.call(
    {
      out: (l) => {
        if (l.includes("done") && l.includes("CLAUDE.md") && !lstatOrNullT(link)) {
          fs.mkdirSync(path.dirname(link), { recursive: true });
          fs.symlinkSync(src, link, "junction");
        }
      },
    },
    "--apply",
  );
  assert.equal(r.code, 1, r.text);
  const u = s.go("--apply", "--uninstall");
  assert.equal(u.code, 0, u.text);
  assert.equal(fs.realpathSync(link), fs.realpathSync(src));
});

function lstatOrNullT(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

test("a stale lock is not removed while another run recovers it", (t) => {
  const s = sandbox(t);
  const lock = path.join(stateDir(s), "lock");
  const stale = `999999999 ${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`;
  const live = `${process.pid} ${"1".repeat(8)}-1111-1111-1111-${"1".repeat(12)}`;
  s.write(lock, stale);
  s.write(`${lock}.recover`, live);
  const r = s.go("--apply");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /lock\.recover/);
  assert.equal(s.read(lock), stale);
  assert.equal(s.read(`${lock}.recover`), live);
  fs.rmSync(`${lock}.recover`);
  assert.equal(s.go("--apply").code, 0);
  assert.deepEqual(fs.readdirSync(stateDir(s)).filter((n) => n.startsWith("lock")), []);
});

test("a state file from another version stops the run", (t) => {
  const s = sandbox(t);
  const file = path.join(stateDir(s), "state.json");
  const old = JSON.stringify({ version: 2, files: {}, links: {}, settings: {} });
  s.write(file, old);
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /another workflow-tools version/);
  assert.equal(s.read(file), old);
});

test("hooks from a stopped run that cannot be told apart need --force", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  s.write(file, "{}");
  const before = hashOf(fs.readFileSync(file));
  assert.equal(s.go("--apply", "--hooks").code, 0);
  const stateFile = path.join(stateDir(s), "state.json");
  const state = JSON.parse(s.read(stateFile));
  const k = stateKey(file);
  const record = state.settings[k];
  delete state.settings[k];
  state.pending = { [`settings:${k}`]: { kind: "settings", key: k, path: file, prev: null, record, before, after: hashOf(fs.readFileSync(file)) } };
  s.write(stateFile, JSON.stringify(state));
  const cfg = settingsOf(s);
  cfg.theme = "dark";
  s.write(file, JSON.stringify(cfg));
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /cannot tell which hooks/);
  assert.ok(settingsOf(s).hooks);
  const f = s.go("--apply", "--uninstall", "--force");
  assert.equal(f.code, 0, f.text);
  assert.deepEqual(settingsOf(s), { theme: "dark" });
});

test("unclear hooks that are gone already need nothing", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  const record = { path: file, cli: "claude", hooks: desiredHooks(path.join(s.repo, "tools", "claude-hooks")).map((h) => h), deny: [DENY[0]] };
  s.write(file, JSON.stringify({ theme: "dark" }));
  pending(s, [{ kind: "settings", key: stateKey(file), path: file, prev: null, record, before: "1".repeat(64), after: "2".repeat(64) }]);
  const r = s.go("--apply", "--uninstall");
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(settingsOf(s), { theme: "dark" });
});

test("a block recorded for one CLI is left alone for another", (t) => {
  const s = sandbox(t);
  assert.equal(s.go("--apply", "--cli", "codex").code, 0);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  const text = s.read(file);
  const r = s.call({ env: { CODEX_HOME: path.join(s.root, "codex2"), VIBE_HOME: path.join(s.home, ".codex") } }, "--apply", "--uninstall", "--cli", "vibe");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /managed by workflow-tools for codex/);
  assert.equal(s.read(file), text);
});

test("two CLIs that share one skills folder stop the run", (t) => {
  const s = sandbox(t);
  const r = s.call({ env: { CODEX_HOME: path.join(s.home, ".claude") } }, "--apply");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /(claude and codex|codex and claude) both use .*skills/);
});

test("skill links in an earlier config home follow a moved repository", (t) => {
  const s = sandbox(t);
  const old = path.join(s.home, ".claude-old");
  fs.mkdirSync(old);
  assert.equal(s.call({ env: { CLAUDE_CONFIG_DIR: old } }, "--apply").code, 0);
  const moved = `${s.repo}-moved`;
  fs.renameSync(s.repo, moved);
  const go = (...argv) => run({ argv, repo: moved, home: s.home, env: {}, hostname: "Box-1", out: () => {} });
  assert.equal(go("--apply"), 0);
  assert.equal(go("--check"), 0);
  assert.equal(fs.realpathSync(path.join(old, "skills", "demo")), fs.realpathSync(path.join(moved, "skills", "demo")));
});

test("an edited checkout in an earlier config home is unlinked", (t) => {
  const s = sandbox(t);
  const up = upstream(s);
  const old = path.join(s.home, ".claude-old");
  fs.mkdirSync(old);
  assert.equal(s.call({ env: { CLAUDE_CONFIG_DIR: old } }, "--apply", "--external").code, 0);
  s.write(path.join(up.checkout, "SKILL.md"), SRC_KEEP);
  const r = s.go("--check");
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /claude-old/);
});

test("decimal and huge settings numbers that would change stop the run", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".claude", "settings.json");
  for (const text of ['{"a":9007199254740993.0}', '{"a":1e400}', '{"a":-1E400}', '{"a":0.30000000000000000001}']) {
    s.write(file, text);
    const r = s.go("--apply", "--hooks");
    assert.equal(r.code, 2, `${text}: ${r.text}`);
    assert.equal(s.read(file), text);
  }
  s.write(file, '{"a":[1.5,1e3,0.1,1.0,-0,100.25,1e-7,123456789012345680000]}');
  const r = s.go("--apply", "--hooks");
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(settingsOf(s).a, [1.5, 1000, 0.1, 1, 0, 100.25, 1e-7, 123456789012345680000]);
});

test("a hook script that is a folder stops the run", (t) => {
  const s = sandbox(t);
  const guard = path.join(s.repo, "tools", "claude-hooks", "guard.mjs");
  fs.rmSync(guard);
  fs.mkdirSync(guard);
  const r = s.go("--apply", "--hooks");
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /guard\.mjs is missing or is not a file/);
});

test("blank lines and spaces the user typed around the block are kept", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  s.write(file, "\n\n  \n");
  assert.equal(s.go("--apply").code, 0);
  const text = s.read(file);
  assert.ok(text.endsWith(`${END}\n\n\n\n  \n`), JSON.stringify(text));
  s.write(file, text.replace(`${END}\n\n`, `${END}\n\n\n`));
  s.write(path.join(s.repo, "rules", "AGENTS.md"), "# Rules v2\n");
  assert.equal(s.go("--apply").code, 0);
  assert.ok(s.read(file).endsWith(`${END}\n\n\n\n\n  \n`), JSON.stringify(s.read(file)));
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.equal(s.read(file), "\n\n\n  \n");
});

test("text added right after the block keeps its place", (t) => {
  const s = sandbox(t);
  const file = path.join(s.home, ".codex", "AGENTS.md");
  assert.equal(s.go("--apply").code, 0);
  s.write(file, `${s.read(file)}mine\n`);
  s.write(path.join(s.repo, "rules", "AGENTS.md"), "# Rules v2\n");
  assert.equal(s.go("--apply").code, 0);
  assert.ok(s.read(file).endsWith(`${END}\nmine\n`), JSON.stringify(s.read(file)));
  assert.equal(s.go("--apply", "--uninstall").code, 0);
  assert.equal(s.read(file), "mine\n");
});

test("another skill folder at the same pin gets its own checkout", (t) => {
  const s = sandbox(t);
  const dir = path.join(s.root, "upstream");
  for (const d of ["first", "second"]) s.write(path.join(dir, d, "SKILL.md"), `---\nname: ${d}\n---\n`);
  upstream(s, { up: "first" });
  assert.equal(s.go("--apply", "--external").code, 0);
  const third = JSON.parse(s.read(path.join(s.repo, "third-party.json")));
  third.repos[0].skills = { up: "second" };
  s.write(path.join(s.repo, "third-party.json"), JSON.stringify(third));
  const r = s.go("--apply");
  assert.equal(r.code, 0, r.text);
  assert.match(s.read(path.join(s.home, ".claude", "skills", "up", "SKILL.md")), /name: second/);
  assert.equal(fs.readdirSync(path.join(stateDir(s), "external")).filter((n) => !n.startsWith(".")).length, 1);
  assert.equal(s.go("--check").code, 0);
});
