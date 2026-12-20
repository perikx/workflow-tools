#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const GENERIC = [
  { name: "Windows home path", re: /[A-Za-z]:[\\/]+Users[\\/]+(?!alex\b|<|\$|%|Public\b|runneradmin\b)[A-Za-z0-9._-]+/g },
  { name: "Linux home path", re: /\/home\/(?!alex\b|<|\$|runner\b|user\b)[a-z0-9._-]+/g },
  { name: "macOS home path", re: /\/Users\/(?!alex\b|<|\$|runner\b|Shared\b)[A-Za-z0-9._-]+/g },
  { name: "Tailscale address", re: /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g },
  { name: "email address", re: /(?<![:/\w.%+-])[A-Za-z0-9][A-Za-z0-9._%+-]*@(?!example\.(?:com|org|net|invalid)\b|users\.noreply\.github\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g },
];

export function loadPatterns(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => ({ name: "private pattern", re: new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") }));
}

export function scan(text, patterns) {
  const hits = [];
  const lines = text.split("\n");
  for (const { name, re } of patterns) {
    lines.forEach((line, i) => {
      for (const m of line.matchAll(re)) hits.push({ line: i + 1, name, match: m[0] });
    });
  }
  return hits;
}

export function checkRepo(repo, patterns) {
  const files = execFileSync("git", ["-C", repo, "ls-files", "-z", "-co", "--exclude-standard"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const hits = [];
  for (const rel of files) {
    for (const h of scan(rel, patterns)) hits.push({ ...h, rel, line: 0 });
    const file = path.join(repo, rel);
    if (!fs.existsSync(file)) continue;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) continue;
    for (const h of scan(buf.toString("utf8"), patterns)) hits.push({ ...h, rel });
  }
  return hits;
}

function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const patterns = [...GENERIC, ...loadPatterns(path.join(repo, "local", "private-patterns.txt"))];
  const hits = checkRepo(repo, patterns);
  for (const h of hits) console.log(`${h.rel}:${h.line ? `${h.line}:` : " file name:"} ${h.name}: ${h.match}`);
  if (hits.length) {
    console.log(`${hits.length} possible private identifiers. Replace them with a neutral example, then run again.`);
    process.exitCode = 1;
  } else {
    console.log("No private identifiers found.");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
