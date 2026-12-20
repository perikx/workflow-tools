#!/usr/bin/env node
import {readFileSync} from "node:fs";
import {sync} from "./sync.mjs";
import {berry} from "./lib/berry.mjs";
import {terminal, Cancelled} from "./lib/terminal.mjs";
import {connect, devices, invite, redeem, remember} from "./lib/pair.mjs";
import {dir, labels, load, memory, memoryServer, origin, overview, pool, roles, root, setup} from "./lib/workstation.mjs";

async function confirm(label) {
  const ui = terminal();
  try {
    if (!await ui.confirm(label)) throw new Cancelled();
  } finally { ui.close(); }
}

async function interactive(command, profile) {
  const ui = terminal();
  try {
    if (command === "setup") {
      const saved = await setup(ui, profile);
      if (!saved) return;
      const action = saved.role === "main" ? "invite" : "pair";
      try { await pairing(ui, action, saved); }
      catch (error) {
        console.error(error instanceof Cancelled ? "Cancelled after setup." : error.message);
        console.error("Run workflow.cmd " + action + " to retry.");
        process.exitCode = 4;
      }
      return;
    }
    await pairing(ui, command, profile);
  } finally { ui.close(); }
}

async function pairing(ui, command, profile) {
  console.log("Use an existing SSH key and a verified host key. No SSH or build access changes.");
  if (command === "invite") {
    if (profile.role !== "main") throw Error("Run invite on the main computer.");
    const choices = Object.fromEntries(profile.agents.map(id => [id, labels[id]]));
    const share = profile.agents.length ? await ui.choose("Share agent names once", choices, [], true) : [];
    if (!await ui.confirm("Create a single-use code for five minutes?")) throw new Cancelled();
    console.log("Code  " + invite(dir, profile, share));
    console.log("Run workflow.cmd pair on the other computer.");
    return;
  }
  if (!["worker", "laptop"].includes(profile.role)) throw Error("Pair a build worker or development laptop.");
  const host = await ui.field("Main computer SSH alias");
  const code = await ui.field("One-time code", true);
  if (!await ui.confirm("Send this computer's name, role and ID to " + host + "?")) throw new Cancelled();
  const result = connect(host, code, profile);
  remember(dir, result.peer);
  console.log("Paired with " + result.peer.name + ".");
  if (profile.role === "laptop" && result.agents.length) {
    console.log("Shared agents  " + result.agents.map(id => labels[id]).join(", "));
    if (await ui.confirm("Review these agents in setup?")) await setup(ui, profile, result.agents);
  }
}

async function main([command, ...args]) {
  if (command === "berry" && args[0] === "check") return berry("check");
  const profile = load();
  if (command === "receive") {
    try {
      const result = redeem(dir, profile, JSON.parse(readFileSync(0, "utf8")));
      console.log(JSON.stringify(result));
    } catch { process.exitCode = 3; }
    return;
  }
  if (command === "setup") return interactive(command, profile);
  if (!profile) throw Error("Run workflow.cmd setup first.");
  if (command === "berry") {
    if (!profile.berry) throw Error("Enable Berry review roles in setup first.");
    const goal = args.slice(1).join(" ").trim();
    if (args[0] !== "run" || !goal) throw Error('Use workflow berry run "task".');
    console.log("Project  " + process.cwd());
    console.log("Berry can edit files and run commands. Your configured provider may charge for this run.");
    await confirm("Start this review?");
    return berry("run", goal);
  }
  if (command === "invite" || command === "pair") return interactive(command, profile);
  if (command === "sync") {
    if (!profile.updates) throw Error("Automatic updates are off.");
    return sync(root, origin, !profile.agents.length, profile.agents);
  }
  if (command === "night") return pool(profile, "night");
  if (command === "memory") return memory(profile, args.join(" "));
  if (command === "memory-mcp") return memoryServer(profile);
  if (command === "memory-server") {
    if (!profile.memory) throw Error("Enable Agent Memory in setup first.");
    console.log("Any local process can read chats and secrets and change memory facts without a login.");
    console.log("Use the printed MCP URL for this session. Press Ctrl+C to stop.");
    await confirm("Share this index on this computer?");
    return memoryServer(profile, true);
  }
  if (["run", "queue", "remove"].includes(command)) return pool(profile, command, args[0]);
  if (command && command !== "status") throw Error("Run workflow.cmd for available commands.");
  overview(profile);
  if (command === "status") {
    console.log("\nPaired computers");
    const peers = devices(dir);
    if (!peers.length) console.log("  None");
    for (const peer of peers) console.log("  " + peer.name + "  " + roles[peer.role]);
    console.log();
    if (profile.pool) pool(profile, "dashboard", args[0]);
    else console.log("Build Pool is off. No jobs to show.");
  } else {
    console.log("\nworkflow setup   Change settings\nworkflow status  Computers and jobs");
    if (profile.role === "main") console.log("workflow invite  Add a computer");
    if (["worker", "laptop"].includes(profile.role)) console.log("workflow pair    Join a main computer");
    if (profile.memory) {
      console.log("workflow memory <query>  Search local logs");
      console.log("workflow memory-mcp  Connect one client over standard input and output");
      console.log("workflow memory-server  Share memory on this computer");
    }
    if (profile.berry) console.log('workflow berry run "task"  Start a review');
    if (profile.pool && profile.role !== "worker") console.log("workflow run|queue|remove <branch>  Manage checks");
    console.log("\nIn PowerShell, use workflow.cmd.");
  }
}

main(process.argv.slice(2)).catch(error => {
  if (error instanceof Cancelled) {
    console.error("Cancelled.");
    process.exitCode = 130;
  } else {
    console.error(error.message);
    process.exitCode = 1;
  }
});
