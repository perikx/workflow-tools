#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "local") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.test\.(mjs|cjs)$/.test(entry.name)) files.push(full);
  }
}
walk(repo);
const result = spawnSync(process.execPath, ["--test", ...files.sort()], { stdio: "inherit", cwd: repo });
process.exitCode = result.status ?? 1;
