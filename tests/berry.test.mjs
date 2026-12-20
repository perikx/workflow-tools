import test from "node:test";
import assert from "node:assert/strict";
import {berry} from "../lib/berry.mjs";
import {main, reviewed} from "../tools/berry/review/main.mjs";
import {plan} from "../lib/workstation.mjs";

function fixture({dirty = false, fail, defects = 0, passed = true, evidence = "test passed", empty = false} = {}) {
  const calls = [], output = [];
  return {
    calls, output, io:{write:text => output.push(text)},
    roles:() => calls.map(c => c.name).filter(n => n !== "computer_exec"),
    call(name, input, options) {
      calls.push({name, input, options});
      let value;
      if (name === "computer_exec") {
        assert.equal(input.command, "git");
        assert.ok(["status", "diff"].includes(input.args[0]));
        value = {exitCode:0, stdout:dirty ? input.args[0] === "diff" ? "+new" : " M app.js\n" : ""};
      }
      if (name === "implement") { dirty = !empty; value = "author opinion"; }
      if (name === "hunt") value = {candidates:["try input zero"]};
      if (name === "verify") value = {confirmed:defects-- > 0 ? ["zero fails"] : [], passed, evidence};
      return {wait:() => ({status:name === fail ? "failed" : "completed", value})};
    },
  };
}

function reply(step, value, ctx) {
  return reviewed({state:step.state, outcome:{status:"completed", value:{value}}}, ctx);
}

test("review separates roles, sends the diff and retests only verified fixes", async () => {
  const ctx = fixture({defects:1});
  const step = await main({goal:"change"}, ctx);
  assert.deepEqual(ctx.roles(), ["implement", "tests", "hunt", "verify", "fix", "tests", "hunt", "verify"]);
  const find = name => ctx.calls.find(c => c.name === name);
  assert.deepEqual(find("hunt").input, {goal:"change", git:"git", changes:" M app.js", diff:"+new"});
  assert.ok(find("hunt").options.deny.includes("computer_exec"));
  assert.ok(find("verify").options.deny.includes("files_write"));
  assert.deepEqual(find("verify").input.candidates, ["try input zero"]);
  assert.deepEqual(find("fix").input.confirmed, ["zero fails"]);
  assert.equal(step.wait.binding, "io_read");
  assert.equal((await reply(step, "approve", ctx)).status, "approved");
});

test("a failed check, unchanged tree or unresolved defect prevents approval", async () => {
  for (const options of [{passed:false}, {empty:true}, {defects:5}]) {
    const ctx = fixture(options);
    const step = await main("task", ctx);
    assert.equal(ctx.roles().filter(n => n === "fix").length, options.defects ? 2 : 0);
    assert.equal((await reply(step, "approve", ctx)).wait.binding, "io_read");
    assert.equal((await reply(step, "reject", ctx)).status, "rejected");
  }
});

test("feedback starts a fresh review and errors stop the run", async () => {
  const ctx = fixture();
  const step = await reply(await main("task", ctx), "also check zero", ctx);
  assert.match(step.state.task.goal, /also check zero/);
  const cycle = ["implement", "tests", "hunt", "verify"];
  assert.deepEqual(ctx.roles(), [...cycle, ...cycle]);
  await assert.rejects(main("task", fixture({dirty:true})), /clean/);
  await assert.rejects(main("task", fixture({fail:"tests"})), /did not complete/);
  await assert.rejects(main("task", fixture({evidence:""})), /evidence/);
});

test("WSL receives the workspace and user text as arguments", () => {
  const calls = [];
  function run(cmd, args) {
    if (cmd === "where.exe") return "C:/Git/git.exe\r\n";
    assert.equal(cmd, "wsl.exe");
    if (args.at(-1) === "C:/Git/git.exe") return "/mnt/c/Git/git.exe\n";
    if (args[1] === "wslpath") return "/mnt/c/test folder\n";
    calls.push(args);
  }
  const goal = '@file "quote" $(echo unsafe) & $HOME';
  berry("run", goal, run, true);
  assert.deepEqual(calls[0], ["--exec", "sh", "-lc", 'exec berry "$@"', "workflow", "run",
    "/mnt/c/test folder", "--workspace", "/mnt/c/test folder", "--persist", "--input",
    JSON.stringify({goal, git:"/mnt/c/Git/git.exe"})]);
  assert.throws(() => berry("run", "", run, true), /task/);
  assert.throws(() => berry("check", null, () => { throw Error(); }, true), /WSL/);
});

test("setup remembers optional roles and memory and excludes workers", async () => {
  let role = "standalone", enabled = [];
  const ui = {choose(title, choices, selected) {
    if (title === "Computer") return role;
    if (title === "Agents") return [];
    assert.equal("berry" in choices, role !== "worker");
    assert.equal("memory" in choices, role !== "worker");
    assert.deepEqual(selected, enabled);
    return role === "worker" ? [] : ["berry", "memory"];
  }};
  const old = await plan(ui);
  assert.ok(old.memory && old.berry);
  enabled = ["memory", "berry"];
  assert.equal((await plan(ui, old)).berry, true);
  role = "worker";
  enabled = ["pool"];
  const worker = await plan(ui, old);
  assert.ok(!worker.berry && !worker.memory);
});
