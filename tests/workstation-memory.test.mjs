import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, writeFileSync, rmSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {root} from "../lib/workstation.mjs";

function workstation(t, enabled) {
  const home = mkdtempSync(join(tmpdir(), "memory setup "));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const env = {...process.env, WORKFLOW_TOOLS_HOME:home, HOME:home, USERPROFILE:home,
    AGENT_MEMORY_ONLY_ROOTS:"claude=" + home, AGENT_MEMORY_DB:join(home, "other.db")};
  writeFileSync(join(home, "workstation.json"), JSON.stringify({root, memory:enabled, python:"py.exe"}));
  const run = (args, input = "") => spawnSync(process.execPath, ["workflow.mjs", ...args],
    {cwd:root, env, input, encoding:"utf8", timeout:15000});
  return {home, run};
}

test("disabled memory does not start either MCP transport", t => {
  const {run, home} = workstation(t, false);
  for (const cmd of ["memory-server", "memory-mcp"]) {
    const res = run([cmd]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Enable Agent Memory/);
  }
  assert.equal(existsSync(join(home, "workstation-memory.db")), false);
});

if (process.platform === "win32") test("local search and two MCP sessions share only the workstation index", t => {
  const {run, home} = workstation(t, true);
  writeFileSync(join(home, "session.jsonl"), JSON.stringify({timestamp:"2026-01-01T00:00:00Z",
    type:"user", sessionId:"sample", message:{role:"user", content:"orangepeel fixture"}}) + "\n");
  const search = run(["memory", "orangepeel"]);
  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stdout, /orangepeel fixture/);
  function call(name, args) {
    const input = JSON.stringify({jsonrpc:"2.0", id:1, method:"tools/call", params:{name, arguments:args}});
    const res = run(["memory-mcp"], input + "\n");
    assert.equal(res.status, 0, res.stderr);
    const {result} = JSON.parse(res.stdout);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const event = call("memory_search", {query:"orangepeel"}).events[0];
  call("memory_remember", {key:"fixture.color", value:"apricot", sources:[event.seq]});
  assert.equal(call("memory_search", {query:"apricot"}).facts[0].value, "apricot");
  assert.match(run(["memory", "apricot"]).stdout, /fixture.color/);
  assert.equal(existsSync(join(home, "other.db")), false);
});
