import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyze, decide, isCheck, declaredNoCheck, readTail, MAX_BLOCKS } from "./stop-check.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoFile = path.join(here, "guard.mjs");
const docFile = path.join(here, "README.md");
const tempFile = path.join(tmpdir(), "x", "scratch.mjs");

let n = 0;
function use(name, input) {
  const id = `toolu_${++n}`;
  return { id, line: JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } }) };
}
function result(id, isError = false) {
  return JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "x" }] } });
}
function call(name, input, isError = false) {
  const u = use(name, input);
  return [u.line, result(u.id, isError)];
}
const edit = (file) => call("Edit", { file_path: file, old_string: "a", new_string: "b" });
const bash = (command, isError = false) => call("Bash", { command }, isError);

test("isCheck accepts real checks and rejects version probes", () => {
  for (const c of [
    "node ~/.workflow-tools/tools/quiet-run/quiet-run.mjs --label t -- pnpm test",
    "pnpm test",
    "npm run lint",
    "pnpm ci:local",
    "pnpm run typecheck",
    "npx vitest run src/a.test.ts",
    "pytest -v tests",
    "python -m unittest discover",
    "node --test tools/claude-hooks/guard.test.mjs",
    "cargo clippy",
    "go test ./...",
    "Invoke-Pester tests",
    "pwsh -File tools/x.test.ps1",
    "bash scripts/check.sh",
    "cd app && pnpm test",
    "pnpm --filter web test",
    "pnpm -r test",
    "pnpm -F api run typecheck",
    "pnpm build",
    "pnpm abnahme ka",
    "yarn workspace web lint",
    "node --check x.mjs",
    "python tests/test_settings.py",
    "PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tools/claude-settings",
    "node ~/.workflow-tools/tools/quiet-run/quiet-run.mjs --label t --shell -- \"cd app && pnpm test\"",
    "if pnpm test; then echo ok; fi",
    "ssh dev@build-host \"cd C:/x && pnpm test\"",
    "wsl -e bash -lc \"cd ~/workspace/app && pnpm lint\"",
    "npx tsc --noEmit",
    "cargo test",
    "./scripts/check.sh",
    "timeout 400 pnpm exec vitest run lib/a.test.ts",
    "for i in 0 1; do timeout -k 5 170 pnpm typecheck; done",
    "CI=1 timeout 600 node node_modules/vitest/vitest.mjs run lib/a.test.ts",
    "MSYS_NO_PATHCONV=1 wsl -d Ubuntu -- bash -lc 'cd ~/w && timeout 300 pnpm -s exec vitest run a.test.ts'",
    "python -m uv run --frozen ruff check src tests",
    "uv run --with pytest pytest -q",
    "git archive HEAD | docker run --rm -i node:24 bash -c 'tar x && pnpm test'",
    "ssh build-host 'bash ~/gate-run.sh'",
    "pwsh -NoProfile -File tools/check-links.ps1",
    "uvx -q ruff@0.16.9 check deploy/contract.py",
    "env -u OPENROUTER_API_KEY timeout 600 ./node_modules/.bin/vitest run a.test.ts",
    "cat > $S/gate.sh <<'EOF'\ncd /c/x\npnpm test:db x\nEOF\nscp -q $S/gate.sh build-host:gate.sh && ssh build-host 'bash gate.sh'",
    "docker compose run --rm web pytest",
    "docker compose -f ci.yml exec -T api pnpm test",
    "pnpm lint || true; pnpm test",
    "pnpm test 2>&1 || exit 1",
    "pytest -v",
    "node quiet-run.mjs --label t -- pnpm test",
    "node quiet-run.mjs --shell -- \"pnpm lint && pnpm typecheck\"",
  ]) assert.equal(isCheck(c), true, c);
  for (const c of [
    "pnpm --version",
    "vitest --help",
    "git status",
    "ls",
    "echo test",
    "pnpm install",
    "node build.mjs",
    "grep -rn eslint package.json",
    "git commit -m 'fix(lint): make eslint pass'",
    "pnpm add -D vitest",
    "cat vitest.config.ts",
    "cat ~/AppData/Local/Temp/opencode/quiet-run/guard-1.log",
    "echo pnpm test",
    "cat > notes.md <<'EOF'\npnpm test\nEOF",
    "bash scripts/deploy.sh",
    "docker run --rm node:24 node -v",
    "npm view knip version",
    "ls node_modules/.bin | grep vitest",
    "pnpm test || true",
    "pnpm test 2>&1 || :",
    "pnpm lint && pnpm test || exit 0",
    "pnpm test 2>&1 | tail -5 || true",
    "docker compose up -d",
    "node quiet-run.mjs -- echo hi",
    "node tools/quiet-run/quiet-run.mjs --shell -- \"git status\"",
    "tsc -v",
  ]) {
    assert.equal(isCheck(c), false, c);
  }
});

test("code edit without a check needs a check", () => {
  const r = analyze([...edit(repoFile)]);
  assert.equal(r.needsCheck, true);
  assert.deepEqual(r.files, [repoFile]);
});

test("a passing check after the edit satisfies it", () => {
  assert.equal(analyze([...edit(repoFile), ...bash("pnpm test")]).needsCheck, false);
});

test("a failed check or a check before the edit does not count", () => {
  assert.equal(analyze([...edit(repoFile), ...bash("pnpm test", true)]).needsCheck, true);
  assert.equal(analyze([...bash("pnpm test"), ...edit(repoFile)]).needsCheck, true);
});

test("docs, temp files, failed edits and sidechains are ignored", () => {
  assert.equal(analyze([...edit(docFile)]).needsCheck, false);
  assert.equal(analyze([...edit(tempFile)]).needsCheck, false);
  assert.equal(analyze([...call("Edit", { file_path: repoFile }, true)]).needsCheck, false);
  const side = JSON.parse(edit(repoFile)[0]);
  side.isSidechain = true;
  assert.equal(analyze([JSON.stringify(side)]).needsCheck, false);
  assert.equal(analyze(["not json \"tool_use\"", ""]).needsCheck, false);
});

const userTurn = (text, uuid) => JSON.stringify({ type: "user", uuid, message: { role: "user", content: text } });
const stopFeedback = () => JSON.stringify({ type: "user", isMeta: true, uuid: "meta", message: { content: "Stop hook feedback:\n[node x]: Stop check (1 of 3)" } });
const notification = () => JSON.stringify({ type: "user", uuid: "n", origin: { kind: "task-notification" }, message: { content: "<task-notification>done</task-notification>" } });

test("only edits in the current user turn count", () => {
  const before = [userTurn("fix it", "u1"), ...edit(repoFile)];
  const r = analyze(before);
  assert.equal(r.needsCheck, true);
  assert.equal(r.turn, "u1");
  assert.equal(analyze([...before, userTurn("what did you change?", "u2")]).needsCheck, false);
  assert.equal(analyze([...before, stopFeedback()]).needsCheck, true);
  assert.equal(analyze([...before, notification()]).turn, "u1");
  assert.equal(analyze([...before, userTurn("and the test?", "u2"), ...edit(repoFile)]).turn, "u2");
});

test("readTail drops the cut first line", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stop-check-tail-"));
  try {
    const file = path.join(dir, "t.jsonl");
    const body = edit(repoFile);
    writeFileSync(file, ["x".repeat(100), ...body].join("\n"));
    const lines = readTail(file, Buffer.byteLength(body.join("\n")) + 10);
    assert.ok(lines.every((l) => !l.startsWith("x")));
    assert.equal(analyze(lines).needsCheck, true);
    assert.deepEqual(readTail(file), ["x".repeat(100), ...body]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("No check line passes", () => {
  assert.equal(declaredNoCheck("Done.\nNo check: one-off migration script"), true);
  assert.equal(declaredNoCheck("Done. There is no check"), false);
});

test("decide blocks, counts per user turn and gives up after the cap", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stop-check-test-"));
  try {
    const transcript = path.join(dir, "t.jsonl");
    const lines = [userTurn("fix it", "u1"), ...edit(repoFile)];
    writeFileSync(transcript, lines.join("\n"));
    const state = { counterFile: () => path.join(dir, "count.json") };
    const input = { session_id: "s", transcript_path: transcript, last_assistant_message: "Done." };
    for (let i = 1; i <= MAX_BLOCKS; i++) {
      const out = decide(input, undefined, state);
      assert.equal(out.code, 2);
      assert.match(out.stderr, new RegExp(`\\(${i} of ${MAX_BLOCKS}\\)`));
      assert.match(out.stderr, /quiet-run/);
      assert.equal(out.stdout, "Checks missing");
    }
    const last = decide(input, undefined, state);
    assert.equal(last.code, 0);
    assert.match(JSON.parse(last.stdout).systemMessage, /without a passing check/);
    writeFileSync(transcript, [...lines, ...edit(repoFile)].join("\n"));
    assert.equal(decide(input, undefined, state).code, 0);
    writeFileSync(transcript, [...lines, userTurn("next", "u2"), ...edit(repoFile)].join("\n"));
    assert.equal(decide(input, undefined, state).code, 2);
    writeFileSync(transcript, [...lines, ...bash("node --test x.test.mjs")].join("\n"));
    assert.equal(decide(input, undefined, state).code, 0);
    assert.equal(decide({ ...input, transcript_path: path.join(dir, "missing.jsonl") }, undefined, state).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hook process exits 2, then passes with the kill switch and on bad input", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stop-check-proc-"));
  try {
    const transcript = path.join(dir, "t.jsonl");
    writeFileSync(transcript, edit(repoFile).join("\n"));
    const script = path.join(here, "stop-check.mjs");
    const sessionId = `proc-${process.pid}-${Date.now()}`;
    const input = JSON.stringify({ session_id: sessionId, transcript_path: transcript, last_assistant_message: "ok" });
    const blocked = spawnSync(process.execPath, [script], { input, encoding: "utf8" });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /Stop check \(1 of 3\)/);
    const off = spawnSync(process.execPath, [script], { input, encoding: "utf8", env: { ...process.env, AGENT_GUARDS_OFF: "1" } });
    assert.equal(off.status, 0);
    const bad = spawnSync(process.execPath, [script], { input: "{not json", encoding: "utf8" });
    assert.equal(bad.status, 0);
    rmSync(path.join(tmpdir(), "workflow-tools-stop-check", `${sessionId}.json`), { force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("feedback from this hook never resets the reminder count", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stop-check-loop-"));
  try {
    const transcript = path.join(dir, "t.jsonl");
    const feedback = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "Stop hook feedback:\nChecks missing" }] } });
    const state = { counterFile: () => path.join(dir, "count.json") };
    const input = { session_id: "s", transcript_path: transcript, last_assistant_message: "Done." };
    let lines = [userTurn("fix it", "u1"), ...edit(repoFile)];
    const codes = [];
    for (let i = 0; i <= MAX_BLOCKS + 2; i++) {
      writeFileSync(transcript, lines.join("\n"));
      codes.push(decide({ ...input, stop_hook_active: i > 0 }, undefined, state).code);
      lines = [...lines, feedback, ...edit(repoFile)];
    }
    assert.equal(codes.filter((c) => c === 2).length, MAX_BLOCKS);
    assert.equal(codes.at(-1), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("arguments of an app are not check flags", () => {
  assert.equal(isCheck("node app.js test"), false);
  assert.equal(isCheck("node app.js -c config.json"), false);
  assert.equal(isCheck("node --test tests/a.test.mjs"), true);
  assert.equal(isCheck("node -c app.js"), true);
  assert.equal(isCheck("deno test"), true);
});
