import test from "node:test";
import assert from "node:assert/strict";
import {account, memoryArgs} from "../lib/agents.mjs";
import {checkTeam, localReview, roleArgs, runRole} from "../lib/review.mjs";
import {plan} from "../lib/workstation.mjs";

async function configure(agents, previous, overrides = {}) {
  const ui = {choose(title, items, initial) {
    if (title === "Computer") return "standalone";
    if (title === "Agents") return agents;
    if (title === "Options") return ["berry","memory"];
    if (title === "Memory access in workflow sessions")
      assert.deepEqual(Object.keys(items).sort(), agents.filter(id => ["codex","claude"].includes(id)).sort());
    return overrides[title] ?? initial;
  }};
  return plan(ui, previous);
}

test("one agent needs no role prompts and memory access is separate", async () => {
  const p = await configure(["claude","gemini"]);
  assert.deepEqual(Object.values(p.team), Array(5).fill("claude"));
  assert.deepEqual(p.memoryAgents, []);
  assert.deepEqual(memoryArgs(p,"claude"), []);
  assert.deepEqual(memoryArgs(p,"gemini"), []);
  const both = await configure(["claude","codex"]);
  assert.deepEqual(Object.values(both.team), ["claude","codex","codex","claude","claude"]);
});

test("custom roles persist and removing an agent removes its access and assignments", async () => {
  const agents = ["codex","claude","vibe"];
  const p = await configure(agents, null, {"Review team":"edit","Write code":"codex",
    "Find bugs":"claude","Memory access in workflow sessions":["codex"]});
  assert.equal(p.team.implement, "codex");
  assert.equal(p.team.hunt, "claude");
  const again = await configure(agents,p);
  assert.deepEqual(again.team,p.team);
  assert.deepEqual(again.memoryAgents,["codex"]);
  const changed = await configure(["claude"],again);
  assert.deepEqual(changed.memoryAgents,[]);
  assert.deepEqual(Object.values(changed.team),Array(5).fill("claude"));
  assert.throws(() => checkTeam({...p, agents:["claude"]}, () => "Signed in"), /Choose/);
  const old = await configure(["claude"],{role:"standalone",berry:true});
  assert.equal(old.team, undefined);
  const migrated = await configure(["claude"],old,{"Review provider":"local"});
  assert.equal(migrated.team.verify,"claude");
});

test("account checks discard private output, refuse API credentials and stop before a model", async () => {
  const status = (stdout, stderr = "", status = 0) => () => ({status,stdout,stderr});
  assert.equal(account("claude",status('{"loggedIn":true,"email":"private"}')), "Signed in");
  assert.equal(account("claude",status('{"loggedIn":false}', "", 1)), "Sign in");
  assert.equal(account("claude",status('{"loggedIn":true,"authMethod":"apiKey"}')), "API credentials");
  assert.equal(account("codex",status("","Logged in using ChatGPT")), "Signed in");
  assert.equal(account("codex",status("","Not logged in",1)), "Sign in");
  assert.equal(account("codex",status("Logged in using an API key")), "API credentials");
  assert.equal(account("codex",status("unknown")), "Check failed");
  const p = await configure(["claude"]);
  for (const reason of ["Sign in","Check failed","API credentials"])
    await assert.rejects(localReview(p,"goal",{}, {status:() => reason,run:assert.fail}), /workflow.cmd accounts/);
  await assert.rejects(localReview(p,"goal",{}, {status:() => "Signed in",run:assert.fail,
    execute:() => ({stdout:"dirty"})}), /clean Git/);
  await localReview(p,"goal",{confirm:() => false},{status:() => "Signed in",run:assert.fail,
    execute:() => ({stdout:""})});
});

test("MCP only attaches to chosen agent sessions and read-only roles have limited tools", () => {
  const agents = ["claude","codex"];
  const p = {agents,memory:true,memoryAgents:agents};
  const config = JSON.parse(memoryArgs(p,"claude")[1]).mcpServers.workflow_memory;
  assert.equal(config.command, process.execPath);
  assert.equal(config.args.at(-1), "memory-mcp");
  assert.match(memoryArgs(p,"codex").join(" "),/memory-mcp/);
  assert.deepEqual(memoryArgs({...p,memory:false},"codex"),[]);
  assert.deepEqual(memoryArgs({...p,agents:[]},"claude"),[]);
  const hunt = roleArgs(p,"hunt","claude");
  assert.equal(hunt[hunt.indexOf("--tools")+1],"Read,Glob,Grep");
  assert.ok(roleArgs(p,"hunt","codex").includes("shell_tool"));
  assert.ok(roleArgs(p,"verify","codex").includes("read-only"));
  assert.ok(roleArgs(p,"implement","codex").includes("workspace-write"));
});

test("the Berry flow routes every step and recheck through the selected clients", async () => {
  const p = await configure(["codex","claude"],null,{"Memory access in workflow sessions":["claude"]});
  let changed = false, checks = 0;
  const calls = [];
  const execute = args => ({exitCode:0,stdout:args[0] === "rev-parse" ? "base" : changed ? " M index.js" : ""});
  function run(id,args,options) {
    calls.push(id);
    assert.ok(options.input.includes("test task"));
    assert.equal(args.some(a => a.includes("memory-mcp")), id === "claude");
    assert.ok(!args.some(a => a.includes("test task")));
    changed = true;
    let text = "edited";
    if (options.input.includes("Return only JSON")) {
      if (options.input.includes("Try each candidate")) {
        checks++;
        text = JSON.stringify({passed:checks > 1,confirmed:checks === 1 ? ["zero fails"] : [],evidence:"ran fixture"});
      } else text = '{"candidates":["try zero"]}';
    }
    return {status:0,stdout:id === "claude" ? JSON.stringify({subtype:"success",result:text}) : text};
  }
  const ui = {confirm:() => true,choose:(_,items) => { assert.ok(items.approve); return "approve"; }};
  assert.equal(await localReview(p,"test task",ui,{run,execute,status:() => "Signed in"}),"approved");
  assert.deepEqual(calls,["claude","codex","codex","claude","claude","codex","codex","claude"]);
  assert.throws(() => runRole(p,"hunt",{},() => ({status:0,stdout:"ok"})),/invalid report/);
  assert.throws(() => runRole(p,"verify",{},() => ({status:1})),/failed/);
});

test("inspection cannot pass if a reviewer changes the tracked diff", async () => {
  const p = await configure(["codex"]);
  let diff = "";
  function execute(args) {
    return {exitCode:0,stdout:args[0] === "rev-parse" ? "base" : diff};
  }
  function run(id, args) {
    const hunt = args.includes("shell_tool");
    diff = hunt ? "unexpected edit" : "edit";
    return {status:0, stdout:hunt ? '{"candidates":[]}' : "done"};
  }
  await assert.rejects(localReview(p,"task",{confirm:() => true},
    {status:() => "Signed in",run,execute}), /changed during inspection/);
});
