import {execFileSync} from "node:child_process";
import {resolve} from "node:path";

const review = resolve(import.meta.dirname, "../tools/berry/review");

export function berry(action, goal, run = execFileSync, windows = process.platform === "win32") {
  if (action !== "check" && !(action === "run" && goal?.trim()))
    throw Error('Use workflow berry check or workflow berry run "task".');
  const linuxPath = path => windows
    ? run("wsl.exe", ["--exec", "wslpath", "-a", path], {encoding:"utf8"}).trim()
    : path;
  try {
    const args = [action, linuxPath(review)];
    if (action === "run") {
      const git = windows
        ? linuxPath(run("where.exe", ["$PATH:git.exe"], {encoding:"utf8"}).split(/\r?\n/)[0])
        : "git";
      args.push("--workspace", linuxPath(process.cwd()), "--persist", "--input", JSON.stringify({goal, git}));
    }
    const options = {stdio:"inherit"};
    if (windows) run("wsl.exe", ["--exec", "sh", "-lc", 'exec berry "$@"', "workflow", ...args], options);
    else run("berry", args, options);
  } catch {
    throw Error("Berry failed. Check Berry in WSL on Windows and run workflow berry check.");
  }
}
