import {spawnSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {delimiter, isAbsolute, join, resolve} from "node:path";

export const labels = {codex:"Codex", claude:"Claude Code", gemini:"Gemini CLI / Antigravity", opencode:"OpenCode", vibe:"Mistral Vibe"};
export const steps = {implement:"Write code", tests:"Write tests", hunt:"Find bugs", verify:"Verify results", fix:"Fix bugs"};
const packages = {codex:["@openai/codex"], claude:["@anthropic-ai/claude-code"], gemini:["@google/gemini-cli"], opencode:["opencode-ai", "@opencode/cli"]};
const entry = resolve(import.meta.dirname, "../workflow.mjs");

export function supported(agents) {
  return ["claude", "codex"].filter(id => agents.includes(id));
}

export function assignments(agents, old = {}) {
  const ids = supported(agents);
  if (!ids.length) throw Error("Select Claude Code or Codex in setup.");
  return Object.fromEntries(Object.keys(steps).map(key => [key, ids.includes(old[key]) ? old[key]
    : (["tests","hunt"].includes(key) ? ids.at(-1) : ids[0])]));
}

export function printTeam(team) {
  for (const [step, title] of Object.entries(steps)) console.log("  " + title.padEnd(17) + labels[team[step]]);
}

export async function chooseTeam(ui, agents, previous) {
  const team = assignments(agents, previous);
  const ids = supported(agents);
  if (ids.length === 1) return team;
  printTeam(team);
  const mode = await ui.choose("Review team", {keep:"Use these roles", edit:"Choose each role"}, "keep");
  if (mode === "edit") {
    const choices = Object.fromEntries(ids.map(id => [id, labels[id]]));
    for (const [key, title] of Object.entries(steps)) team[key] = await ui.choose(title, choices, team[key]);
  }
  return team;
}

export function executable(id) {
  if (!Object.hasOwn(labels, id)) throw Error("Unknown agent.");
  if (process.platform !== "win32") return [id];
  for (const folder of process.env.PATH.split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const exe = join(folder, id + ".exe");
    if (existsSync(exe)) return [exe];
    if (!existsSync(join(folder, id + ".cmd"))) continue;
    for (const name of packages[id] ?? []) {
      const base = join(folder, "node_modules", name);
      const file = join(base, "package.json");
      if (!existsSync(file)) continue;
      const {bin} = JSON.parse(readFileSync(file, "utf8"));
      const target = typeof bin === "string" ? bin : bin?.[id];
      if (!target || !existsSync(join(base, target))) continue;
      const path = join(base, target);
      return /\.exe$/i.test(path) ? [path] : [process.execPath, path];
    }
    break;
  }
  throw Error("Cannot find the executable for " + labels[id] + ". Check PATH and run setup again.");
}

export function invoke(id, args, options = {}) {
  const [command, ...prefix] = executable(id);
  return spawnSync(command, [...prefix, ...args], {encoding:"utf8", ...options});
}

const login = {claude:["auth", "login", "--claudeai"], codex:["login", "--device-auth"]};

export function account(id, run = invoke) {
  if (!Object.hasOwn(login, id)) return "Check in app";
  try {
    const args = id === "claude" ? ["auth", "status", "--json"] : ["login", "status"];
    const result = run(id, args, {timeout:10000, cwd:import.meta.dirname});
    if (result.error || result.signal) return "Check failed";
    if (id === "claude") {
      const status = JSON.parse(result.stdout);
      if (status.loggedIn === false) return "Sign in";
      if (result.status === 0 && status.loggedIn === true) {
        if (/api.?key|console/i.test(status.authMethod ?? "") ||
            (status.apiKeySource && status.apiKeySource !== "none")) return "API credentials";
        return "Signed in";
      }
    } else {
      const output = result.stdout + "\n" + result.stderr;
      if (/not logged in/i.test(output)) return "Sign in";
      if (/api.?key/i.test(output)) return "API credentials";
      if (result.status === 0 && /logged in/i.test(output)) return "Signed in";
    }
  } catch {}
  return "Check failed";
}

export function signIn(id) {
  if (!Object.hasOwn(login, id)) throw Error("Open this agent to sign in.");
  if (invoke(id, login[id], {stdio:"inherit", cwd:import.meta.dirname}).status !== 0) throw Error("Sign-in did not finish.");
  console.log(labels[id] + "  " + account(id));
}

export function memoryArgs(p, id) {
  if (!p.memory || !p.agents.includes(id) || !p.memoryAgents?.includes(id)) return [];
  const command = process.execPath;
  const args = [entry, "memory-mcp"];
  const env = {};
  for (const key of ["WORKFLOW_TOOLS_HOME","AGENT_MEMORY_ONLY_ROOTS","CODEX_HOME","CLAUDE_CONFIG_DIR"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (id === "claude") return ["--mcp-config", JSON.stringify({mcpServers:{workflow_memory:{command, args, env}}})];
  if (id === "codex") return ["-c", "mcp_servers.workflow_memory.command=" + JSON.stringify(command),
    "-c", "mcp_servers.workflow_memory.args=" + JSON.stringify(args),
    ...Object.entries(env).flatMap(([key,value]) => ["-c","mcp_servers.workflow_memory.env." + key + "=" + JSON.stringify(value)])];
  return [];
}

export function launch(p, id) {
  if (!p.agents.includes(id)) throw Error("Select this agent in setup.");
  if (invoke(id, memoryArgs(p, id), {stdio:"inherit"}).status !== 0)
    throw Error(labels[id] + " exited with an error.");
}
