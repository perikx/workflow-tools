#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./lib/install.mjs";

const major = Number(process.versions.node.split(".")[0]);
if (major < 22) {
  console.error(`workflow-tools needs Node.js 22 or newer. This is ${process.version}.`);
  process.exit(2);
}

process.exitCode = run({
  argv: process.argv.slice(2),
  repo: path.dirname(fileURLToPath(import.meta.url)),
  home: os.homedir(),
  env: process.env,
  hostname: os.hostname(),
});
