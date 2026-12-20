import {execFileSync, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {existsSync} from "node:fs";
import {homedir} from "node:os";
import {dirname, resolve} from "node:path";

const root = dirname(fileURLToPath(import.meta.url));
export function sync(dir, origin, toolsOnly = false, agents = null) {
  const options = {cwd: dir, encoding: "utf8", timeout: 120000, env: {...process.env, GIT_TERMINAL_PROMPT:"0"}};
  const git = (...args) => execFileSync("git", args, options).trim();
  const verify = () => {
    if (git("remote", "get-url", "origin") !== origin) throw Error("Unexpected origin. Check the remote.");
    if (git("branch", "--show-current") !== "main" || git("status", "--porcelain"))
      throw Error("Switch to main and save local changes before syncing.");
  };
  const install = flag => {
    const scope = agents ? ["--cli", agents.join(",")] : [];
    const result = spawnSync(process.execPath, ["install.mjs", flag, ...scope], {...options, stdio: "inherit", timeout: 900000});
    if (result.status !== 0) throw Error("Check installer output. Resolve conflicts before syncing again.");
  };
  verify();
  const state = resolve(process.env.WORKFLOW_TOOLS_HOME || resolve(homedir(), ".workflow-tools"), "state.json");
  if (!toolsOnly && !existsSync(state)) throw Error("No active installation. Run setup first.");
  const base = git("rev-parse","HEAD");
  git("fetch", "--no-tags", "origin", "refs/heads/main");
  const next = git("rev-parse", "FETCH_HEAD");
  git("merge-base", "--is-ancestor", base, next);
  verify();
  if (git("rev-parse","HEAD") !== base) throw Error("Checkout changed. Retry.");
  if (base !== next) git("merge", "--ff-only", next);
  if (!toolsOnly) {
    install("--apply");
    install("--check");
  }
  console.log("Current main " + next.slice(0, 12));
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.slice(2).some(a => a !== "--tools-only")) throw Error("Usage: node sync.mjs [--tools-only]");
    sync(root, "https://github.com/perikx/workflow-tools.git", process.argv.includes("--tools-only"));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
