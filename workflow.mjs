#!/usr/bin/env node
import {readFileSync} from "node:fs";
import {sync} from "./sync.mjs";
import {berry} from "./lib/berry.mjs";
import {account, launch, signIn, supported} from "./lib/agents.mjs";
import {checkTeam, localReview} from "./lib/review.mjs";
import {terminal, Cancelled} from "./lib/terminal.mjs";
import {connect, devices, invite, redeem, remember} from "./lib/pair.mjs";
import {buildTarget, dir, labels, load, memory, memoryServer, origin, overview, pool, roles, root, setup} from "./lib/workstation.mjs";

async function prompt(method, ...args) {
  const ui = terminal();
  try { return await ui[method](...args); }
  finally { ui.close(); }
}

const menu = {
  choose:(...args) => prompt("choose", ...args),
  field:label => prompt("field", label),
  confirm:label => prompt("confirm", label),
};

async function confirm(label) {
  if (!await menu.confirm(label)) throw new Cancelled();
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

function accounts(p) {
  const states = {};
  for (const id of p.agents) {
    states[id] = account(id);
    console.log(labels[id].padEnd(27) + states[id]);
  }
  return states;
}

async function manageAccounts(p, states = accounts(p)) {
  if (!p.agents.length) throw Error("Select an agent in setup first.");
  const choices = {done:"Done"};
  for (const id of p.agents) {
    if (states[id] === "Signed in") continue;
    choices[id] = (supported([id]).length ? "Sign in to " : "Open ") + labels[id];
  }
  if (Object.keys(choices).length === 1) return;
  const id = await menu.choose("Accounts", choices, Object.keys(choices)[1]);
  if (id === "done") return;
  if (!supported([id]).length) return launch(p, id);
  console.log("The provider may require a browser. Complete sign-in directly with the provider.");
  await confirm("Start sign-in for " + labels[id] + "?");
  signIn(id);
}

async function startReview(p, goal) {
  if (!p.berry) throw Error("Enable Berry review roles in setup first.");
  if (!goal) throw Error('Use workflow berry run "task".');
  console.log("Project  " + process.cwd());
  console.log("Task  " + goal);
  if (p.team) {
    const ids = [...new Set(Object.values(p.team))].filter(id => supported(p.agents).includes(id));
    const states = {};
    for (const id of ids) {
      states[id] = account(id);
      if (states[id] === "Signed in") continue;
      console.log(labels[id] + "  " + states[id]);
      await manageAccounts({agents:[id]}, states);
      states[id] = account(id);
      if (states[id] !== "Signed in") return;
    }
    return localReview(p, goal, menu, {status:id => states[id]});
  }
  console.log("Berry in WSL can edit files and run commands. Your provider may charge for this run.");
  await confirm("Start this review?");
  return berry("run", goal);
}

async function home(p, afterSetup = false) {
  if (!afterSetup) overview(p);
  let states = afterSetup && p.agents.length ? accounts(p) : undefined;
  for (;;) {
    const missing = supported(p.agents).some(id => states && states[id] !== "Signed in");
    const next = await actionMenu(p, missing ? "accounts" : afterSetup ? "done" : undefined);
    if (next === "done") return;
    if (next === "setup") {
      await interactive("setup", p);
      if (process.exitCode === 4) return;
      p = load();
      states = accounts(p);
      afterSetup = true;
      continue;
    }
    try {
      if (next === "accounts") await manageAccounts(p, states);
      else await action(p, next);
    } catch (error) {
      if (!(error instanceof Cancelled)) console.error(error.message);
    }
    states = undefined;
    afterSetup = false;
    p = load();
  }
}

async function actionMenu(p, initial) {
  const options = {
    ...(p.berry && {task:"Start a review task"}),
    ...(p.agents.length && {open:"Open an agent", accounts:"Manage sign-in"}),
    ...(p.memory && {memory:"Search local memory"}),
    ...(p.pool && p.role !== "worker" && {build:"Build Pool"}),
    status:"Computers and jobs",
    ...(p.role === "main" && {invite:"Invite a computer"}),
    ...(["worker","laptop"].includes(p.role) && {pair:"Pair with a main computer"}),
    setup:"Change settings", done:"Exit",
  };
  return menu.choose("What next?", options, initial ?? Object.keys(options)[0]);
}

async function action(p, choice) {
  if (choice === "task") {
    const goal = await menu.field("What should the team change?");
    if (goal) return startReview(p, goal);
    return;
  }
  if (choice === "open") {
    const choices = Object.fromEntries(p.agents.map(id => [id, labels[id]]));
    const id = p.agents.length === 1 ? p.agents[0] : await menu.choose("Open an agent", choices, p.agents[0]);
    if (p.memory && p.memoryAgents?.includes(id)) console.log("Agent Memory is available in this session.");
    return launch(p, id);
  }
  if (choice === "memory") {
    const query = await menu.field("Search local chats");
    if (query) memory(p, query, true);
    return;
  }
  if (choice === "build") {
    console.log("Project  " + buildTarget(p));
    const actions = {run:"Check a pushed branch", ...(p.night && {queue:"Queue for night merge"}),
      remove:"Remove from queue"};
    const operation = await menu.choose("Build Pool", actions, "run");
    const branch = await menu.field("Branch name");
    if (branch) {
      if (operation === "queue") console.log("A passing check can push directly to the base branch tonight.");
      await confirm(actions[operation] + "  " + branch + "?");
      pool(p, operation, branch);
    }
    return;
  }
  return main([choice]);
}

async function main([command, ...args]) {
  const profile = load();
  if (command === "berry" && args[0] === "check") {
    if (!profile?.team) return berry("check");
    checkTeam(profile);
    console.log("Review accounts signed in. No model started.");
    return;
  }
  if (command === "receive") {
    try {
      const result = redeem(dir, profile, JSON.parse(readFileSync(0, "utf8")));
      console.log(JSON.stringify(result));
    } catch { process.exitCode = 3; }
    return;
  }
  if (command === "setup" || (!profile && !command && process.stdin.isTTY)) {
    await interactive("setup", profile);
    if (process.exitCode === 4) return;
    try { await home(load(), true); }
    catch (error) {
      if (error instanceof Cancelled) return;
      console.error("Settings saved. " + error.message);
      process.exitCode = 4;
    }
    return;
  }
  if (!profile) throw Error("Run workflow.cmd setup first.");
  if (!command && process.stdin.isTTY && process.stdout.isTTY) return home(profile);
  if (command === "accounts") return manageAccounts(profile);
  if (command === "berry") {
    if (args[0] !== "run") throw Error('Use workflow berry run "task".');
    return startReview(profile, args.slice(1).join(" ").trim());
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
  if (command && !["status", "info"].includes(command)) throw Error("Run workflow.cmd for available commands.");
  overview(profile);
  if (command === "status") {
    if (profile.agents.length) accounts(profile);
    console.log("\nPaired computers");
    const peers = devices(dir);
    if (!peers.length) console.log("  None");
    for (const peer of peers) console.log("  " + peer.name + "  " + roles[peer.role]);
    console.log();
    if (profile.pool) pool(profile, "dashboard", args[0]);
    else console.log("Build Pool is off. No jobs to show.");
  } else {
    console.log("\nworkflow setup   Change settings\nworkflow status  Computers and jobs");
    if (profile.agents.length) console.log("workflow accounts  Manage sign-in");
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
