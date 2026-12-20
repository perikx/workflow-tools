import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync} from "node:fs";
import {homedir, hostname} from "node:os";
import {isAbsolute, join, resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {agentHomes, run} from "./install.mjs";
import {hashBytes, writeAtomic} from "./fsutil.mjs";
import {Cancelled} from "./terminal.mjs";
import {berry} from "./berry.mjs";
import {chooseTeam, labels, printTeam, supported} from "./agents.mjs";
export {labels};

export const root = resolve(import.meta.dirname, "..");
export const origin = "https://github.com/perikx/workflow-tools.git";
export const dir = resolve(process.env.WORKFLOW_TOOLS_HOME || join(homedir(), ".workflow-tools"));
export const roles = {main:"Main computer", worker:"Build worker", laptop:"Development laptop", standalone:"Standalone"};
const file = join(dir, "workstation.json");
const homes = agentHomes({home:homedir(), env:process.env});

export function load() {
  if (!existsSync(file)) return null;
  const profile = JSON.parse(readFileSync(file, "utf8"));
  if (profile.root !== root) throw Error("Run setup from the original checkout at " + profile.root);
  return profile;
}

function readPool(path) {
  if (!path || !isAbsolute(path)) throw Error("Enter the full path to a trusted pool file.");
  const bytes = readFileSync(path);
  const config = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  const hosts = config.hosts ?? ["local"];
  if (!Array.isArray(hosts) || !hosts.length || hosts.some(host =>
    typeof host !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/.test(host)))
    throw Error("Use local or trusted SSH aliases in hosts.");
  const remote = hosts.filter(host => host !== "local");
  if (typeof config.repo !== "string" || typeof config.base !== "string" || !config.base ||
      /[\x00-\x1f]/.test(config.base) || !config.steps?.length)
    throw Error("Set repo, base and steps in the pool file.");
  if (/^https?:\/\/[^/]*@|[?#\x00-\x1f]/i.test(config.repo))
    throw Error("Use a repository URL without credentials or query parameters.");
  return {config, remote, digest:hashBytes(bytes)};
}

export async function plan(ui, old, suggested) {
  const role = await ui.choose("Computer", roles, old?.role ?? "standalone");
  const worker = role === "worker";
  const detected = homes.filter(h => existsSync(h.dir)).map(h => h.cli);
  const defaults = detected.length ? detected : ["codex"];
  const agents = worker ? [] : await ui.choose("Agents", labels, suggested ?? old?.agents ?? defaults, true);
  const clients = supported(agents);
  const choices = {
    ...(!worker && {memory:"Agent Memory (local index)"}),
    updates:"Automatic updates (hourly)",
    pool:"Build Pool",
    ...(!worker && {berry:clients.length ? "Berry review team" : "Berry review team (requires WSL provider)"}),
    ...(role === "main" && {pair:"Invite a computer after setup"}),
    ...(!suggested && ["worker", "laptop"].includes(role) && {pair:"Pair with a main computer after setup"}),
  };
  const enabled = await ui.choose("Options", choices, Object.keys(choices).filter(key =>
    old && old.role === role ? old[key] : key === "pool" && (worker || role === "main")), true);
  const profile = {root, role, name:hostname(), id:old?.id ?? randomUUID(), agents,
    memory:enabled.includes("memory"), updates:enabled.includes("updates"), pool:enabled.includes("pool"), night:false,
    berry:enabled.includes("berry"), pair:enabled.includes("pair")};
  if (profile.berry && clients.length) {
    const previous = old?.berry && !old.team;
    const local = !previous || await ui.choose("Review provider", {
      wsl:"Keep my Berry provider in WSL", local:"Use selected agents on this computer",
    }, "wsl") === "local";
    if (local) profile.team = await chooseTeam(ui, agents, old?.team);
  }
  if (profile.memory && clients.length) {
    console.log("Selected clients can send chats and secrets to their provider. Leave empty for local search only.");
    profile.memoryAgents = await ui.choose("Memory access in workflow sessions",
      Object.fromEntries(clients.map(id => [id, labels[id]])),
      clients.filter(id => old?.memory && old.memoryAgents?.includes(id)), true);
  }
  if (profile.pool && !worker) {
    const source = await ui.choose("Builds", {local:"Check workflow-tools locally", custom:"Use my trusted pool file"},
      old?.config && old.role === role ? "custom" : "local");
    if (source === "custom") {
      const path = await ui.field(old?.config ? "Pool file (Enter to keep " + old.config + ")" : "Full path to pool file");
      profile.config = path || old?.config;
      const {config, remote, digest} = readPool(profile.config);
      if (remote.length && role !== "main") throw Error("Only the main computer can use remote workers.");
      profile.digest = digest;
      console.log("Project  " + config.repo + "  " + config.base);
      if (remote.length) {
        console.log("SSH workers  " + remote.join(", "));
        if (!await ui.confirm("Let the pool run commands on these workers?")) throw new Cancelled();
      }
      if (role === "main" && config.allow_merge === true) {
        profile.night = await ui.choose("Night merges", {off:"Off", on:"Push checked queue entries at 01:05"}, "off") === "on";
      } else if (role === "main") console.log("Night merges require allow_merge in the pool file.");
    }
  }
  return profile;
}

export function overview(p) {
  console.log("\n" + roles[p.role] + "  " + p.name);
  console.log("Agents  " + (p.agents.map(id => labels[id]).join(", ") || "None"));
  for (const [key, title] of Object.entries({memory:"Agent Memory", berry:"Berry roles", updates:"Automatic updates", pool:"Build Pool", night:"Night merges"}))
    console.log(title.padEnd(19) + (p[key] ? "On" : "Off"));
  if (p.config) console.log("Pool file  " + p.config);
  if (p.berry && p.team) printTeam(p.team);
  if (p.berry && !p.team) console.log("Review provider    Berry in WSL");
  if (p.memory) console.log("Memory access      " + (p.memoryAgents?.map(id => labels[id]).join(", ") || "Local search only"));
}

function windows(step, profile) {
  const output = execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    join(root, "scripts", "windows.ps1"), step], {
    env:{...process.env, WORKFLOW_PLAN:JSON.stringify(profile)}, encoding:"utf8",
    stdio:["inherit", "pipe", "inherit"], cwd:root,
  });
  return output.trim().split(/\r?\n/).at(-1);
}

function python(p, cwd, args, env = process.env, capture = false) {
  return execFileSync(p.python, ["-3", "-B", ...args], {cwd, env, encoding:"utf8",
    stdio:["inherit", capture ? "pipe" : "inherit", "inherit"]});
}

function memoryCommand(p, args, capture = false) {
  if (!p.memory) throw Error("Enable Agent Memory in setup first.");
  const env = {...process.env, AGENT_MEMORY_DB:join(dir, "workstation-memory.db")};
  const cwd = join(root, "tools", "agent-memory");
  return python(p, cwd, ["-m", "agent_memory", ...args], env, capture);
}

export function memoryServer(p, http = false) {
  memoryCommand(p, http ? ["daemon", "--port", "0"] : ["serve"]);
}

export function memory(p, query, readable = false) {
  const stats = JSON.parse(memoryCommand(p, ["ingest"], true));
  if (!query) return console.log("Local index updated in " + stats.seconds + "s.");
  const args = ["search", "--", query];
  if (!readable) return memoryCommand(p, args);
  const {facts, pointers, events} = JSON.parse(memoryCommand(p, args, true));
  const results = [
    ...facts.map(f => [f.key, f.value]),
    ...pointers.map(pointer => [pointer.kind, pointer.label]),
    ...events.map(event => [event.role, event.snip]),
  ];
  if (!results.length) console.log("No matches.");
  for (const row of results) console.log(row.join("  ").replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").slice(0,300));
}

export function buildTarget(p) {
  if (!p.config) return "workflow-tools  main  local";
  const {config, digest} = readPool(p.config);
  if (p.digest !== digest) throw Error("Pool file changed. Review it in setup.");
  return config.repo + "  " + config.base;
}

export function pool(p, action, branch) {
  if (!p.pool) throw Error("Enable Build Pool in setup first.");
  const cwd = join(root, "tools", "pool");
  if (p.role === "worker") {
    if (action !== "dashboard") throw Error("Use the coordinator to start a check.");
    const load = JSON.parse(python(p, cwd, ["resources.py"], process.env, true));
    console.log("Local resources  " + (load.eligible ? "Ready" : "At limit") + "  " + load.ram.toFixed(1) + " GiB RAM free");
    console.log("See jobs on the main computer.");
    return;
  }
  const path = p.config || join(root, "tools", "pool", "local.json");
  if (p.config && readPool(path).digest !== p.digest) throw Error("Pool file changed. Review it in setup.");
  const args = ["pool.py", "--config", path, ...(p.config ? ["--digest", p.digest] : ["--local-only"]), action];
  if (action === "night") {
    if (!p.night || p.role !== "main" || !p.config) throw Error("Night merges are off.");
    args.push("--merge");
  } else if (action !== "dashboard") {
    if (!["run", "queue", "remove"].includes(action) || !branch) throw Error("Use run, queue or remove with a branch.");
    args.push(branch);
  } else if (branch === "--watch") args.push(branch);
  python(p, cwd, args, {POOL_REMOTE_PYTHON:"py", ...process.env});
}

function rules(p, flag) {
  const lines = [];
  const code = run({repo:root, home:homedir(), hostname:hostname(), env:process.env,
    argv:["--cli", p.agents.join(","), ...(flag ? [flag] : [])], out:line => lines.push(line)});
  if (code || lines.some(line => line.startsWith("  conflict "))) {
    console.error(lines.join("\n"));
    throw Error("Resolve the installer errors and run setup again.");
  }
  if (!flag) {
    console.log(lines.find(line => line.startsWith("local layer:")));
    for (const h of homes) if (p.agents.includes(h.cli)) console.log("  " + h.dir);
  }
}

export async function setup(ui, old, suggested, platform = windows) {
  const p = await plan(ui, old, suggested);
  const pair = p.pair;
  delete p.pair;
  if (p.updates && execFileSync("git", ["branch", "--show-current"], {cwd:root, encoding:"utf8"}).trim() !== "main")
    throw Error("Automatic updates require the main branch. Leave them off in a preview.");
  overview(p);
  console.log("\nCheckout  " + root);
  if (p.agents.length) {
    rules(p);
    console.log("Install missing CLIs, rules and skills. Keep other profiles.");
  }
  if (p.memory || p.pool) console.log("Install missing Python tools.");
  if (p.berry && !p.team) console.log("Check Berry in WSL. No model starts during setup.");
  if (p.team) console.log("Use local CLI accounts. Each role starts a separate session after you confirm a task.");
  if (p.role === "worker") console.log("No SSH settings change. Allow builds separately on the main computer.");
  if (old?.updates && !p.updates) console.log("Remove the hourly update task.");
  if (old?.night && !p.night) console.log("Remove the nightly merge task.");
  if (pair) console.log("Pair after setup with a verified SSH key. No new access.");
  if (p.memory) console.log("Index local Claude and Codex logs in plaintext. Keep the index when off.");
  if (p.updates) console.log("Run new code from upstream main every hour.");
  if (p.night) console.log("Push tested branches directly to the base at 01:05. No review check.");
  if (!await ui.confirm("Apply these settings?")) throw new Cancelled();
  console.log("Checking required tools...");
  if (p.berry && !p.team) berry("check");
  const pythonPath = platform("Requirements", p);
  if (p.pool || p.memory) p.python = pythonPath;
  if (p.agents.length) {
    for (const h of homes) if (p.agents.includes(h.cli)) mkdirSync(h.dir, {recursive:true});
    rules(p, "--apply");
    rules(p, "--check");
  }
  if (p.memory) memory(p);
  if (p.pool) pool(p, "dashboard");
  platform("Tasks", p);
  writeAtomic(file, JSON.stringify(p, null, 2) + "\n");
  console.log("Settings saved.");
  if (pair) return p;
}
