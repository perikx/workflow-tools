#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_PATHS = [
  /(^|\/)(tests?|__tests__|specs?|e2e)\//i,
  /\.(test|spec)\.[^/]+$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(py|go|rs)$/i,
  /(^|\/)conftest\.py$/i,
  /\.tests\.ps1$/i,
];
const GATE_PATHS = [
  /(^|\/)(vitest|jest|playwright|cypress|karma)\.config\.[^/]+$/i,
  /(^|\/)\.mocharc[^/]*$/i,
  /(^|\/)(pytest\.ini|tox\.ini|noxfile\.py)$/i,
  /(^|\/)scripts\/ci[-_.][^/]+$/i,
  /(^|\/)check\.sh$/i,
  /^\.github\/workflows\//i,
  /^\.githooks\//i,
  /^\.husky\//i,
  /(^|\/)(eslint\.config\.[^/]+|\.eslintrc[^/]*|biome\.jsonc?|\.oxlintrc\.json|ruff\.toml|\.golangci\.ya?ml)$/i,
];
const NOT_TEST_CODE = /\.(snap|md|txt|png|jpe?g|svg|json)$/i;
const SKIP_MARKERS = /\b(it|test|describe|suite|context)\.(skip|only|todo|fixme)\s*\(|\b(xit|xdescribe|xtest|fit|fdescribe)\(|@pytest\.mark\.(skip|xfail)|\bunittest\.skip|\bpytest\.skip\(|\bt\.Skip(Now)?\(|#\[ignore\]|\s-Skip\b|--passWithNoTests|continue-on-error:\s*true|\|\|\s*true\b/;
const TRAILER = /^Test-Change:[ \t]*(\S.*)$/gim;
const PLACEHOLDER = /^<[^>]*>$/;
const TRAILER_LINE = /^[A-Za-z0-9][A-Za-z0-9-]*:[ \t]*\S?/;
const CHECK_SCRIPT = /^-\s*"((?:test|tests|lint|typecheck|type-check|check|ci|verify|e2e|gate)(?:[:.-][^"]*)?)"\s*:/;

export function isGate(file) {
  return GATE_PATHS.some((re) => re.test(file));
}

export function isTest(file) {
  return !NOT_TEST_CODE.test(file) && TEST_PATHS.some((re) => re.test(file));
}

export function isGuarded(file) {
  return isTest(file) || isGate(file);
}

export function addedSkips(patch) {
  return patch.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++") && SKIP_MARKERS.test(line)).length;
}

export function parseNumstat(text) {
  const parts = text.split("\0");
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!m) continue;
    const added = m[1] === "-" ? null : Number(m[1]);
    const deleted = m[2] === "-" ? null : Number(m[2]);
    if (m[3] === "") {
      out.push({ added, deleted, from: parts[i + 1], file: parts[i + 2] });
      i += 2;
    } else {
      out.push({ added, deleted, from: m[3], file: m[3] });
    }
  }
  return out;
}

const lines = (n) => `${n} line${n === 1 ? "" : "s"}`;

export function removedCheckScripts(patch) {
  return patch.split("\n").map((line) => line.match(CHECK_SCRIPT)?.[1]).filter(Boolean);
}

export function findViolations(changes, patchOf = () => "") {
  const out = [];
  for (const c of changes) {
    if (path.posix.basename(c.file) === "package.json" && c.deleted) {
      const names = removedCheckScripts(patchOf(c.file));
      if (names.length) out.push({ file: c.file, why: `check script ${names.map((n) => `"${n}"`).join(", ")} removed or changed` });
      continue;
    }
    if (!isGuarded(c.from)) continue;
    if (c.from !== c.file && !isGuarded(c.file)) {
      out.push({ file: c.from, why: `moved to ${c.file}` });
      continue;
    }
    if (c.deleted === null) {
      out.push({ file: c.from, why: "binary change" });
      continue;
    }
    if (isGate(c.from) && c.deleted > 0) {
      out.push({ file: c.from, why: `gate file: ${lines(c.deleted)} removed or changed` });
      continue;
    }
    if (c.added === 0 && c.deleted > 0) out.push({ file: c.from, why: `${lines(c.deleted)} removed` });
    else if (c.deleted > c.added) out.push({ file: c.from, why: `${lines(c.deleted - c.added)} fewer` });
    else if (c.added > 0) {
      const skips = addedSkips(patchOf(c.file));
      if (skips) out.push({ file: c.file, why: `adds ${skips} skip, only or ignore marker${skips === 1 ? "" : "s"}` });
    }
  }
  return out;
}

function trailerBlock(message) {
  const paragraphs = message.replace(/\r\n/g, "\n").trim().split(/\n[ \t]*\n/);
  if (paragraphs.length < 2) return "";
  const last = paragraphs[paragraphs.length - 1];
  return last.split("\n").every((line) => TRAILER_LINE.test(line) || /^[ \t]+\S/.test(line)) ? last : "";
}

export function reasons(messages) {
  return messages
    .split("\0")
    .flatMap((message) => [...trailerBlock(message).matchAll(TRAILER)])
    .map((m) => m[1].trim())
    .filter((r) => !PLACEHOLDER.test(r));
}

function gitRunner(repo) {
  return (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

export function checkRange({ base, head, repo = ".", git = gitRunner(repo) }) {
  const changes = parseNumstat(git("diff", "--numstat", "-z", "-M", `${base}...${head}`) ?? "");
  const violations = findViolations(changes, (file) => git("diff", "-U0", "-M", `${base}...${head}`, "--", file) ?? "");
  const given = reasons(git("log", "--format=%B%x00", `${base}..${head}`) ?? "");
  return { ok: violations.length === 0 || given.length > 0, violations, reasons: given };
}

export function report(result) {
  if (result.violations.length === 0) return "";
  const list = result.violations.map((v) => `  - ${v.file}: ${v.why}`).join("\n");
  if (result.ok) return `Test guard: tests or gate files changed. Reason given: ${result.reasons.join("; ")}\n${list}`;
  return [
    "Test guard: this branch deletes, shrinks, moves or skips tests, or changes gate files, and no commit gives a reason:",
    list,
    "Never weaken a test to get a change through. If the change corrects an invalid test or gate, add a commit with the trailer",
    "Test-Change: <reason>, for example:",
    '  git commit --allow-empty -m "test: explain the test change" -m "Test-Change: <reason>"',
  ].join("\n");
}

function defaultBase(git) {
  try {
    return git("symbolic-ref", "--short", "refs/remotes/origin/HEAD").trim();
  } catch {
    return "origin/main";
  }
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const repo = opt("--repo") ?? ".";
  const git = gitRunner(repo);
  const base = opt("--base") ?? defaultBase(git);
  const head = opt("--head") ?? "HEAD";
  const result = checkRange({ base, head, repo, git });
  const text = report(result);
  if (text) (result.ok ? process.stdout : process.stderr).write(text + "\n");
  else process.stdout.write(`Test guard: no test or gate change needs a reason in ${base}...${head}.\n`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
