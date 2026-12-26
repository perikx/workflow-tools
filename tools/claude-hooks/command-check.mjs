#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guardsOff, isEntry } from "./guard.mjs";
import { resolveQuiet } from "./quiet-names.mjs";
import { isCheck } from "./stop-check.mjs";

const QUIET_RUN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "quiet-run", "quiet-run.mjs").replace(/\\/g, "/");
const FILTER = /^(?:tail|head|grep|egrep|rg|sed|awk|cut|sort|uniq|wc|tr|cat|less)\b/;
const NOT_WRAPPED = /(?:^|\/)(?:ssh|wsl|docker|podman|docker-compose|surface-lauf)(?:\.exe)?\b/;
const MAX_SUBJECT = 50;

export function split(command) {
  const parts = [];
  const docs = [];
  let text = "";
  let quote = null;
  let depth = 0;
  let heredocs = [];
  const push = (sep) => {
    if (text.trim()) parts.push({ text: text.trim(), sep, docs: [] });
    text = "";
  };
  for (let i = 0; i < command.length; ) {
    const c = command[i];
    if (c === "\\" && quote !== "'") {
      text += command[i + 1] === "\n" ? " " : command.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      text += c;
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      text += c;
      i++;
      continue;
    }
    if (depth || (c === "$" && command[i + 1] === "(") || c === "`") {
      if (c === "`") {
        const end = command.indexOf("`", i + 1);
        text += command.slice(i, end < 0 ? undefined : end + 1);
        i = end < 0 ? command.length : end + 1;
        continue;
      }
      const open = c === "$" && command[i + 1] === "(";
      if (open || c === "(") depth++;
      if (c === ")") depth--;
      text += open ? "$(" : c;
      i += open ? 2 : 1;
      continue;
    }
    const here = c === "<" && command[i - 1] !== "<" ? /^<<-?[ \t]*(['"]?)([\w.-]+)\1/.exec(command.slice(i, i + 80)) : null;
    if (here) {
      heredocs.push({ end: here[2], owner: parts.length });
      text += here[0];
      i += here[0].length;
      continue;
    }
    if (c === "\n") {
      push(";");
      i++;
      for (const { end, owner } of heredocs) {
        const m = new RegExp(`^[\\t ]*${end.replace(/\./g, "\\.")}[\\t ]*$`, "m").exec(command.slice(i));
        docs.push({ owner, body: command.slice(i, m ? i + m.index : undefined) });
        i = m ? i + m.index + m[0].length : command.length;
      }
      heredocs = [];
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      push(two);
      i += 2;
      continue;
    }
    if (c === "|") {
      push("|");
      i += two === "|&" ? 2 : 1;
      continue;
    }
    if (c === ";" || (c === "&" && command[i + 1] !== ">" && !/[<>]/.test(command[i - 1] ?? ""))) {
      push(c);
      i++;
      continue;
    }
    text += c;
    i++;
  }
  push("");
  for (const { owner, body } of docs) parts[owner]?.docs.push(body);
  return parts;
}

function bare(text) {
  let out = text.replace(/^(?:[({\s]+|(?:do|then|else|if|while|until|time|!)\s+)+/, "").replace(/\s*(?:\d?>&\d|&>\s*[^\s)]+|\d?>>?\s*[^\s)&]+)/g, "").replace(/[}\s]+$/, "");
  while (out.endsWith(")") && out.split(")").length > out.split("(").length) out = out.slice(0, -1).trim();
  return out;
}

export function checkProblem(raw) {
  const command = resolveQuiet(raw);
  const parts = split(command);
  const pipefail = /\bset\s+-\w*o\s+pipefail\b/.test(command);
  for (const [i, part] of parts.entries()) {
    const quiet = /quiet-run\.mjs/.test(part.text);
    const direct = isCheck(part.text);
    if (!direct || NOT_WRAPPED.test(bare(part.text))) continue;
    const piped = !pipefail && part.sep === "|" && FILTER.test(parts[i + 1]?.text ?? "");
    if (quiet && !piped) continue;
    const inner = bare(part.text);
    const [, env, run] = /^((?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)*)(.*)$/s.exec(inner);
    const fixed = quiet ? inner : `${env}node ${QUIET_RUN} --label ${label(run)} -- ${run}`;
    const why = piped ? "the pipe replaces the exit code, so a red check looks green" : "its output fills the context";
    return `\`${inner.slice(0, 120)}\` has to go through quiet-run without a pipe: ${why}. Run this instead, and chain the rest as before:\n  ${fixed}\nquiet-run prints a short result, keeps the exit code and names the full log. Wrap every test, lint, typecheck and build in this session the same way.`;
  }
  return null;
}

const label = (text) => /vitest|jest|pytest|\btest\b/.test(text) ? "test" : /lint/.test(text) ? "lint" : /type|tsc|tsrs/.test(text) ? "types" : "check";

function changed(cwd) {
  try {
    return execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trimEnd().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

export function stageProblem(command, cwd, status = changed) {
  if (/\bGIT_INDEX_FILE=/.test(command)) return null;
  let dir = cwd;
  for (const { text } of split(command)) {
    const cd = /^cd\s+(['"]?)([^'"$`]+)\1$/.exec(text);
    if (cd) dir = path.resolve(dir, cd[2].replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
    const m = /^[({\s]*git(?:\s+-C\s+(\S+))?\s+(?:add\s+(.*)|commit\s+(.*))$/s.exec(text);
    if (!m) continue;
    const args = (m[2] ?? "").replace(/\d?>.*$/, "").split(/\s+/).filter(Boolean);
    const paths = args.filter((a) => !a.startsWith("-"));
    const all = m[2] !== undefined
      ? paths.some((p) => p === "." || p === ":/") || (!paths.length && args.some((a) => /^(?:-A|--all|-u|--update)$/.test(a)))
      : /^(?:-\w*a\w*|--all)(?:\s|$)/.test(m[3].trim());
    if (!all) continue;
    const files = status(m[1] ? path.resolve(dir, m[1]) : dir);
    const list = files.slice(0, 25).map((l) => `  ${l}`).join("\n");
    return `this stages everything in the tree, and other sessions may work in it. Stage only the paths you changed: git add -- <path> <path>.${list ? ` Open changes:\n${list}${files.length > 25 ? `\n  and ${files.length - 25} more` : ""}` : ""}`;
  }
  return null;
}

export function subjectProblem(command) {
  for (const { text, docs } of split(command)) {
    const m = /^[({\s]*git\b(?:\s+-[cC]\s+\S+)*\s+commit\b(.*)$/s.exec(text);
    if (!m) continue;
    const quoted = /(?:^|\s)(?:-\w*m|--message)[\s=]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/s.exec(m[1]);
    const message = quoted ? quoted[1] ?? quoted[2] : /(?:^|\s)(?:-\w*F|--file)[\s=]*-/.test(m[1]) ? docs[0] : null;
    const subject = message?.trimStart().split(/\n/)[0].trim();
    if (!subject || /[$`]|^Merge |^Revert "|^(?:fixup|squash|amend)! /.test(subject)) continue;
    if (subject.length > MAX_SUBJECT) return `the commit subject has ${subject.length} characters, the limit is ${MAX_SUBJECT}: "${subject}". Shorten it and move the detail into the body.`;
  }
  return null;
}

export const problem = (command, cwd) => checkProblem(command) ?? stageProblem(command, cwd) ?? subjectProblem(command);

async function main() {
  if (guardsOff()) return 0;
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  const input = JSON.parse(data || "{}");
  const command = input.tool_input?.command;
  if (input.tool_name !== "Bash" || typeof command !== "string" || !command.trim()) return 0;
  const reason = problem(command, input.cwd || process.cwd());
  if (!reason) return 0;
  process.stderr.write(`Not run (workflow-tools command check): ${reason}\n`);
  return 2;
}

if (process.argv[1] && isEntry(process.argv[1], import.meta.url)) main().then((code) => process.exit(code), () => process.exit(0));
