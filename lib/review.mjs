import {spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {account, invoke, labels, memoryArgs, printTeam, steps, supported} from "./agents.mjs";
import {main} from "../tools/berry/review/main.mjs";

const directory = join(import.meta.dirname, "../tools/berry/review");
const formats = {
  hunt:'{"candidates":["reproduction steps"]}',
  verify:'{"passed":false,"confirmed":["reproduced defect"],"evidence":"commands and observations"}. Set passed to true only after all checks pass.',
};

function instructions(name, input) {
  const source = readFileSync(join(directory, name + ".md"), "utf8");
  const body = source.split(/^---\r?$/m)[2]?.trim();
  if (!body) throw Error("Missing instructions for " + name);
  const format = formats[name] ? "Return only JSON in this shape. Use empty arrays for no findings.\n" + formats[name]
    : "Return a short report of your work.";
  return [body, format, JSON.stringify(input)].join("\n\n");
}

export function roleArgs(p, name, id) {
  const observer = name === "hunt" || name === "verify";
  const memory = memoryArgs(p, id);
  if (id === "codex") return ["exec", "--ephemeral", "--no-subagents", "--sandbox", observer ? "read-only" : "workspace-write",
    ...(name === "hunt" ? ["--disable", "shell_tool"] : []), ...memory, "-"];
  if (id !== "claude") throw Error("Unsupported review agent.");
  const tools = observer ? (name === "hunt" ? "Read,Glob,Grep" : "Read,Glob,Grep,Bash") : "Read,Glob,Grep,Bash,Edit,Write";
  return ["-p", "--no-session-persistence", "--output-format", "json", "--tools", tools,
    ...(memory.length ? ["--allowedTools", "mcp__workflow_memory__memory_search,mcp__workflow_memory__memory_read"] : []),
    ...(observer ? [] : ["--permission-mode", "acceptEdits"]), ...memory];
}

export function runRole(p, name, input, run = invoke) {
  const id = p.team[name];
  const title = steps[name] + "  " + labels[id];
  console.log(title);
  const result = run(id, roleArgs(p, name, id), {input:instructions(name, input),
    maxBuffer:16 * 1024 * 1024});
  if (result.status !== 0 || result.error) throw Error(title + " failed. Check the project and account.");
  try {
    let text = result.stdout.trim();
    if (id === "claude") {
      const response = JSON.parse(text);
      if (response.is_error || response.subtype !== "success") throw Error();
      text = response.result.trim();
    }
    if (!text) throw Error();
    if (!formats[name]) return text;
    const report = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    const items = name === "hunt" ? report.candidates : report.confirmed;
    if (!Array.isArray(items) || items.some(item => typeof item !== "string" || !item.trim())) throw Error();
    return report;
  } catch {
    throw Error(title + " returned an invalid report. Review the working tree before you retry.");
  }
}

function git(args) {
  const result = spawnSync("git", args, {encoding:"utf8", maxBuffer:8 * 1024 * 1024});
  if (result.status !== 0 || result.error) throw Error("Use a Git project with at least one commit.");
  return {exitCode:0, stdout:result.stdout};
}

export function checkTeam(p, status = account) {
  const available = supported(p.agents);
  const ids = new Set(Object.keys(steps).map(key => p.team?.[key]));
  for (const id of ids) {
    if (!available.includes(id)) throw Error("Choose the review team in setup again.");
    const state = status(id);
    if (state !== "Signed in") throw Error(labels[id] + "  " + state + ". Run workflow.cmd accounts.");
  }
  return ids;
}

export async function localReview(p, goal, ui, {status = account, run = invoke, execute = git} = {}) {
  const ids = checkTeam(p, status);
  const base = execute(["rev-parse", "--verify", "HEAD"]).stdout;
  if (execute(["status", "--porcelain=v1"]).stdout.trim()) throw Error("Start in a clean Git working tree.");
  printTeam(p.team);
  const shared = [...ids].filter(id => memoryArgs(p, id).length);
  if (shared.length) console.log("Memory access  " + shared.map(id => labels[id]).join(", "));
  console.log("Agents can edit files and run commands. Providers can receive project data and charge for calls.");
  if (!await ui.confirm("Start this review?")) return;
  const ctx = {
    io:{write:text => console.log(text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ""))},
    call(name, input) {
      return {wait() {
        if (name === "computer_exec") return {status:"completed", value:execute(input.args)};
        const value = runRole(p, name, input, run);
        if (execute(["rev-parse", "--verify", "HEAD"]).stdout !== base)
          throw Error("HEAD changed during the review. Inspect the project.");
        if (name === "hunt" || name === "verify") {
          const files = execute(["status","--porcelain=v1","--untracked-files=all"]).stdout.trimEnd();
          const diff = execute(["diff","--no-ext-diff","--no-textconv","HEAD","--"]).stdout.trimEnd();
          if (files !== input.changes || diff !== input.diff)
            throw Error("The project changed during inspection. Check the edits before you continue.");
        }
        return {status:"completed", value};
      }};
    },
  };
  let step = await main({goal}, ctx);
  while (step.wait) {
    const choice = await ui.choose("Decision", {reject:"Stop and keep edits", feedback:"Request changes",
      ...(step.state.passed && {approve:"Approve and keep edits"})}, "reject");
    const value = choice === "feedback" ? await ui.field("Changes for the next review") : choice;
    if (choice === "feedback" && (!value.trim() || /^(approve|reject)$/i.test(value) ||
        !await ui.confirm("Run the team again with this feedback?"))) continue;
    step = await step.resume({state:step.state, outcome:{status:"completed", value:{value}}}, ctx);
  }
  console.log(step.status === "approved" ? "Approved. Review and commit the edits in Git." : "Stopped. Edits remain in the project.");
  return step.status;
}
