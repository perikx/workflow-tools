import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync, spawnSync} from "node:child_process";
import {mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {PassThrough} from "node:stream";
import {terminal, Cancelled} from "../lib/terminal.mjs";
import {connect, devices, invite, redeem, remember} from "../lib/pair.mjs";
import {plan, pool, root} from "../lib/workstation.mjs";

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "workflow setup "));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  return home;
}

const main = {role:"main", name:"desk", id:randomUUID(), agents:["claude", "codex"], root, secret:"private"};
const laptop = {role:"laptop", name:"travel", id:randomUUID(), secret:"history"};

if (process.platform === "win32") test("Windows task actions, triggers and ownership with an in-memory scheduler", () => {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "tests/windows-tasks.ps1"], {cwd:root});
});

test("SSH exchange sends only device fields and returns approved agent names once", t => {
  const home = sandbox(t);
  const remote = join(home, "main"), local = join(home, "client");
  mkdirSync(remote);
  writeFileSync(join(remote, "workstation.json"), JSON.stringify(main));
  const code = invite(remote, main, ["codex"]);
  const ssh = (command, args, options) => {
    assert.equal(command, "ssh");
    assert.ok(args.includes("StrictHostKeyChecking=yes"));
    assert.ok(args.includes("BatchMode=yes"));
    assert.ok(!args.join(" ").includes(code.replaceAll(" ", "")));
    assert.ok(!options.input.includes("history"));
    const result = spawnSync(process.execPath, ["workflow.mjs", "receive"], {
      ...options, cwd:root, env:{...process.env, WORKFLOW_TOOLS_HOME:remote},
    });
    assert.ok(!result.stdout.includes("private"));
    return result;
  };
  assert.throws(() => connect("-V", code, laptop, ssh), /alias/);
  assert.throws(() => connect("desk", code, laptop, () => ({status:255})), /host key/);
  assert.throws(() => connect("desk", "a".repeat(32), laptop, ssh), /Invalid/);
  assert.deepEqual(devices(remote), []);
  const result = connect("desk", code.toUpperCase(), laptop, ssh);
  assert.deepEqual(result.agents, ["codex"]);
  remember(local, result.peer);
  assert.equal(devices(remote)[0].name, "travel");
  assert.equal(devices(local)[0].name, "desk");
  assert.throws(() => connect("desk", code, laptop, ssh), /used/);
  assert.throws(() => invite(remote, main, ["private"]), /Invalid agent list/);
  assert.throws(() => invite(remote, main, ["vibe"]), /Choose/);
});

test("reject expired invitations, role changes and untrusted data", t => {
  const dir = sandbox(t);
  const code = invite(dir, main, ["codex"], 100);
  assert.throws(() => redeem(dir, main, {peer:laptop, code}, 300100), /expired/);
  assert.throws(() => redeem(dir, main, {peer:laptop, code}, 101), /used/);
  const other = invite(dir, main, ["codex"]);
  assert.throws(() => redeem(dir, {...main, role:"worker"}, {peer:laptop, code:other}), /Invalid/);
  assert.throws(() => redeem(dir, main, {peer:{...laptop, id:"../outside"}, code:other}), /device/);
  assert.throws(() => redeem(dir, {...main, agents:[]}, {peer:laptop, code:other}), /Invalid/);
  assert.deepEqual(devices(dir), []);
  const worker = redeem(dir, main, {peer:{...laptop, role:"worker"}, code:invite(dir, main, ["codex"])});
  assert.deepEqual(worker.agents, []);
  assert.throws(() => connect("desk", code, laptop, () => ({
    status:0, stdout:JSON.stringify({peer:main, agents:["--apply"]}),
  })), /Invalid/);
});

test("keyboard handles multi-select, role changes, short terminals and escape", async () => {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = output.isTTY = true;
  input.isRaw = false;
  input.setRawMode = mode => { input.isRaw = mode; };
  output.columns = 46;
  output.rows = 7;
  const ui = terminal(input, output);
  try {
    const pending = plan(ui, {...laptop, agents:[]});
    input.write("\x1b[B\r \x1b[B \r\r");
    const result = await pending;
    assert.equal(result.role, "standalone");
    assert.deepEqual(result.agents, ["codex", "claude"]);
    assert.equal(result.night || result.updates || result.memory || result.pool, false);
    const cancel = ui.field("Code", true);
    input.write("private\x03");
    await assert.rejects(cancel, Cancelled);
    assert.ok(!output.read().toString().includes("private"));
  } finally { ui.close(); }
  assert.equal(input.isRaw, false);
});

test("night merges need a trusted file, explicit opt-in and unchanged contents", async t => {
  const path = join(sandbox(t), "pool.json");
  const cfg = {repo:"project", base:"main", allow_merge:true, steps:[["node","test"]], hosts:["builder"]};
  writeFileSync(path, JSON.stringify(cfg));
  const ui = {choose:async (title, items, initial) => title === "Builds" ? "custom" : initial,
    field:async () => path, confirm:async () => false};
  await assert.rejects(plan(ui, {...main, pool:true}), Cancelled);
  ui.confirm = async () => true;
  await assert.rejects(plan(ui, {...laptop, agents:[], pool:true}), /Only the main/);
  const p = await plan(ui, {...main, pool:true, night:true});
  assert.equal(p.night, false);
  assert.throws(() => pool(p, "night"), /off/);
  writeFileSync(path, JSON.stringify({...cfg, base:"changed"}));
  assert.throws(() => pool({...p, night:true}, "night"), /changed/);
});

test("apply twice in an isolated home, keep private rules and unselected agents", t => {
  const home = sandbox(t);
  const state = join(home, ".workflow-tools");
  const env = {...process.env, HOME:home, USERPROFILE:home, WORKFLOW_TOOLS_HOME:state,
    CODEX_HOME:join(home,".codex"), CLAUDE_CONFIG_DIR:join(home,".claude"),
    VIBE_HOME:join(home,".vibe"), XDG_CONFIG_HOME:join(home,".config")};
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  const local = join(home, "private");
  mkdirSync(local);
  writeFileSync(join(local, "rules.md"), "Keep this local.");
  mkdirSync(env.CODEX_HOME);
  const call = (...args) => execFileSync(process.execPath, args, {cwd:root, env, encoding:"utf8"});
  call("install.mjs", "--apply", "--cli", "codex", "--local", local);
  const source = `
    import {load, setup, labels} from "./lib/workstation.mjs";
    const ui = {choose:async (title, items, initial) => items === labels ? ["codex"] : initial,
      confirm:async () => true};
    await setup(ui, load(), undefined, () => {});
  `;
  call("--input-type=module", "-e", source);
  const first = readFileSync(join(env.CODEX_HOME, "AGENTS.md"), "utf8");
  assert.match(first, /Keep this local/);
  call("--input-type=module", "-e", source);
  assert.equal(readFileSync(join(env.CODEX_HOME, "AGENTS.md"), "utf8"), first);
  assert.ok(!existsSync(join(env.CLAUDE_CONFIG_DIR, "CLAUDE.md")));
  assert.match(call("workflow.mjs"), /Standalone/);
  assert.match(call("workflow.mjs", "status"), /No jobs/);
});
