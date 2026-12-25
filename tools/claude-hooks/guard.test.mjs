import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { allowedActions, checkCommand, gitInfo, tokenize } from "./guard.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WIN = { cwd: "C:\\Users\\alex\\.t3\\worktrees\\repo\\feat-x", home: "C:\\Users\\alex", windows: true };
const LINUX = { cwd: "/home/alex/.t3/worktrees/app/feat-x", home: "/home/alex", windows: false };

let branch = "feat/x";
gitInfo.currentBranch = () => branch;
gitInfo.remoteHead = () => "develop";
gitInfo.isBranch = (cwd, name) => ["main", "master", "develop", "feat/x", "feat/y"].includes(name);

function blocked(command, opts = WIN) {
  return checkCommand(command, opts);
}

test("tokenize keeps quoted separators and splits operators", () => {
  assert.deepEqual(tokenize(`git commit -m "a && git push -f origin main" && ls`), [["git", "commit", "-m", "a && git push -f origin main"], ["ls"]]);
  assert.deepEqual(tokenize("npm test 2>&1 | tail -5"), [["npm", "test", "2>&1"], ["tail", "-5"]]);
});

test("force push to a default branch is blocked in every spelling", () => {
  for (const cmd of [
    "git push --force origin main",
    "git push -f origin master",
    "git push origin main --force",
    "git push --force-with-lease origin main",
    "git push origin +main",
    "git push origin HEAD:main -f",
    "git push -uf origin main",
    "git push --force origin develop",
    "git push origin :main",
    "git push origin --delete master",
    "git -C ../other push -f origin main",
    "cd repo && git push --force origin main",
    "bash -c 'git push -f origin main'",
    "sudo git push -f origin main",
  ]) {
    assert.match(blocked(cmd) ?? "", /default branch/, cmd);
  }
});

test("bare force push follows the current branch", () => {
  branch = "main";
  assert.match(blocked("git push --force") ?? "", /"main"/);
  assert.match(blocked("git push -f origin HEAD") ?? "", /"main"/);
  branch = "feat/x";
  assert.equal(blocked("git push --force"), null);
});

test("normal pushes pass", () => {
  for (const cmd of [
    "git push origin main",
    "git push -u origin feat/x",
    "git push --force-with-lease origin feat/x",
    "git push -f origin fix/main-menu",
    "git push origin --delete feat/old",
    `git commit -m "git push --force origin main"`,
    "git push -q --no-verify origin abc123:refs/tags/build-abc",
  ]) {
    assert.equal(blocked(cmd), null, cmd);
  }
});

test("recursive delete of a catastrophic target is blocked", () => {
  for (const [cmd, opts] of [
    ["rm -rf ~", WIN],
    ["rm -rf ~/", WIN],
    ["rm -rf $HOME/*", WIN],
    ["rm -rf /", LINUX],
    ["rm -rf /c/", WIN],
    ["rm -rf C:\\", WIN],
    ["rm -fr ~/.ssh", LINUX],
    ["rm -rf ~/.ssh/id_ed25519", LINUX],
    ["rm -rf ~/.workflow-tools", WIN],
    ["rm -rf ~/.t3/worktrees", WIN],
    ["rm -rf ~/.claude/projects", WIN],
    ["rm -rf ~/workspace", LINUX],
    ["rm -rf /mnt/c/Users/alex", LINUX],
    ["rm -rf /mnt/c/Users/alex/.workflow-tools", LINUX],
    ["rm -rf /home", LINUX],
    ["rm -rf $BUILD_DIR/*", LINUX],
    ["rm -rf $BUILD_DIR\\", WIN],
    ["if true; then rm -rf ~; fi", LINUX],
    ["{ rm -rf ~; }", LINUX],
    ["if (Test-Path x) { Remove-Item -Recurse -Force $HOME }", { ...WIN, powershell: true }],
    ["rm -rf ${OUT}/*", LINUX],
    ["cd ~ && rm -rf *", LINUX],
    ["rm -rf ../../../..", WIN],
    ["Remove-Item -Recurse -Force -LiteralPath $env:USERPROFILE", { ...WIN, powershell: true }],
    ["Remove-Item -LiteralPath 'C:\\Users\\alex\\.codex' -Recurse -Force", { ...WIN, powershell: true }],
    ["ri -r -fo C:\\Users\\alex\\Desktop", { ...WIN, powershell: true }],
    ["rm -r -fo ~\\.t3", { ...WIN, powershell: true }],
    ["rd /s /q C:\\Users", WIN],
    ["cmd /c rd /s /q D:\\", WIN],
    ["powershell -NoProfile -Command \"Remove-Item -Recurse -Force $env:USERPROFILE\\.ssh\"", WIN],
    ["rm -rf /*", LINUX],
    ["rm -rf /*", WIN],
    ["rm -rf C:/*", WIN],
    ["rm -rf ~/*", LINUX],
    ["Remove-Item -Recurse -Force C:\\*", { ...WIN, powershell: true }],
    ["Remove-Item -Recurse -Force $empty/", { ...WIN, powershell: true }],
    ["wsl -d Ubuntu -u alex -- bash -lc 'rm -rf ~'", WIN],
    ["ssh dev@build-host rm -rf ~", WIN],
  ]) {
    assert.match(blocked(cmd, opts) ?? "", /recursive delete/, cmd);
  }
});

test("normal deletes pass", () => {
  for (const [cmd, opts] of [
    ["rm -rf node_modules dist .next", WIN],
    ["rm -rf /tmp/sbx-repo", LINUX],
    ["rm -rf ~/.t3/worktrees/app/feat-old", LINUX],
    ["rm -rf ~/scratch-check", WIN],
    ["rm -rf \"$tmpdir\"", LINUX],
    ["rm -rf \"$TMPDIR/\"", LINUX],
    ["$out = Join-Path $PWD \"dist\"; Remove-Item -Recurse -Force \"$out\\*\"", { ...WIN, powershell: true }],
    ["rm -rf \"$tmpdir/build\"", LINUX],
    ["rm -rf $(mktemp -d)", LINUX],
    ["rm ~/.claude/settings.json.bak-1", WIN],
    ["rm -rf C:\\Users\\alex\\AppData\\Local\\Temp\\opencode\\x", WIN],
    ["Remove-Item -LiteralPath $dir -Recurse -Force", { ...WIN, powershell: true }],
    ["Remove-Item -LiteralPath 'C:\\Users\\alex\\AppData\\Local\\Temp\\opencode\\run1' -Recurse -Force", { ...WIN, powershell: true }],
    ["Remove-Item -Force C:\\Users\\alex\\Desktop\\note.txt", { ...WIN, powershell: true }],
    ["echo rm -rf ~", WIN],
    ["git rm -r --cached ~/x", WIN],
    ["for d in a b; do rm -rf \"$d/\"; done", WIN],
    ["rm -rf \"$OUT/\"", WIN],
    ["rm -rf C:/Users/alex/AppData/Local/Temp/opencode/*", WIN],
    ["rm -rf ./*", LINUX],
  ]) {
    assert.equal(blocked(cmd, opts), null, cmd);
  }
});

test("prisma writes need a local database URL when one is set", () => {
  for (const cmd of [
    "DIRECT_URL=postgres://u:p@db.abc.supabase.co:5432/postgres pnpm prisma migrate deploy",
    "DIRECT_URL=postgres://localhost/x DATABASE_URL=postgres://prod.example.com/x pnpm prisma db execute --file x.sql",
  ]) {
    assert.match(blocked(cmd, LINUX) ?? "", /prisma/, cmd);
  }
  for (const cmd of [
    "pnpm prisma generate",
    "pnpm prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma",
    "pnpm prisma migrate status",
    "DIRECT_URL=postgres://test:test@localhost:5432/app pnpm prisma migrate deploy",
    "export DIRECT_URL=postgresql://t@127.0.0.1:55432/t && pnpm prisma migrate deploy",
    "pnpm prisma migrate deploy",
    "npx prisma migrate dev --name add_x",
    "prisma migrate dev --create-only",
  ]) {
    assert.equal(blocked(cmd, LINUX), null, cmd);
  }
  assert.equal(blocked("$env:DIRECT_URL = 'postgres://localhost/x'; pnpm prisma migrate deploy", { ...WIN, powershell: true }), null);
});

test("heredoc bodies are data unless a shell reads them", () => {
  assert.equal(blocked("cat > notes.md <<'EOF'\ngit push --force origin main\nrm -rf ~\nEOF", LINUX), null);
  assert.equal(blocked("git commit -F - <<EOF\nfix: stop rm -rf ~ in docs\nEOF", LINUX), null);
  assert.match(blocked("ssh host 'bash -s' <<'EOF'\npnpm exec prisma db push\nEOF", LINUX) ?? "", /prisma/);
  assert.equal(blocked("ssh host 'bash -s' <<'EOF'\nexport DATABASE_URL=postgres://t@localhost/t\npnpm exec prisma db push\nEOF", LINUX), null);
  assert.equal(blocked("ssh host 'cat > notes.md' <<'EOF'\nrm -rf ~\nEOF", LINUX), null);
  assert.match(blocked("bash <<'EOF'\nrm -rf ~\nEOF", LINUX) ?? "", /recursive delete/);
  assert.match(blocked("bash -s <<-EOF\n\tgit push -f origin main\n\tEOF", LINUX) ?? "", /force/);
  assert.equal(blocked("$body = @'\nrm -rf ~\n'@\nSet-Content x.md $body", { ...WIN, powershell: true }), null);
});

test("a branch switch in the same command changes the push target", () => {
  branch = "main";
  assert.equal(blocked("git switch feat/x && git rebase main && git push --force-with-lease", LINUX), null);
  assert.equal(blocked("git checkout -b feat/y && git push -f", LINUX), null);
  branch = "feat/x";
  assert.match(blocked("git switch main && git reset --hard HEAD~1 && git push --force", LINUX) ?? "", /main/);
  assert.match(blocked("for x in 1; do git push -f origin main; done", LINUX) ?? "", /main/);
  branch = "main";
  assert.match(blocked("git checkout . && git push --force", LINUX) ?? "", /main/);
  assert.match(blocked("git checkout -- src && git push --force", LINUX) ?? "", /main/);
  assert.equal(blocked("git checkout feat/y && git push --force", LINUX), null);
  branch = "feat/x";
});

test("push targets in variables, substitutions and wrappers are resolved", () => {
  const PS = { ...WIN, powershell: true };
  branch = "master";
  assert.match(blocked("git push -f origin $(git branch --show-current)", LINUX) ?? "", /master/);
  assert.match(blocked('git push -f origin "$(git rev-parse --abbrev-ref HEAD)"', LINUX) ?? "", /master/);
  branch = "feat/x";
  assert.equal(blocked("git push -f origin $(git branch --show-current)", LINUX), null);
  assert.match(blocked("B=master; git push -f origin $B", LINUX) ?? "", /master/);
  assert.match(blocked('$b = "master"; git push -f origin $b', PS) ?? "", /master/);
  assert.match(blocked('wsl.exe -e bash -lc "git push -f origin master"', WIN) ?? "", /master/);
  assert.match(blocked("wsl -d Ubuntu -- git push --force origin main", WIN) ?? "", /main/);
  assert.match(blocked('ssh -p 22 host "cd repo && git push -f origin main"', LINUX) ?? "", /main/);
  assert.equal(blocked('wsl.exe -e bash -lc "git push -f origin feat/x"', WIN), null);
  assert.equal(blocked("wsl --list --verbose", WIN), null);
});

test("prisma reads variables, wrappers and the .env file", () => {
  const PS = { ...WIN, powershell: true };
  assert.equal(blocked('U="postgresql://t:t@127.0.0.1:55445/t" && DATABASE_URL="$U" DIRECT_URL="$U" npx prisma db push', LINUX), null);
  assert.equal(blocked('$env:DIRECT_URL="postgresql://t:t@127.0.0.1:5432/t"; pnpm prisma migrate deploy', PS), null);
  assert.match(blocked("pnpm --filter api exec prisma migrate deploy", LINUX) ?? "", /prisma/);
  assert.match(blocked("pnpm -F api exec prisma db push", LINUX) ?? "", /prisma/);
  assert.match(blocked("npx prisma@6 migrate deploy --schema ../db/schema.prisma", LINUX) ?? "", /prisma/);
  assert.match(blocked("wsl -d Ubuntu -- bash -lc 'cd ~/workspace/app && pnpm prisma migrate deploy'", WIN) ?? "", /prisma/);
  assert.equal(blocked("wsl -- bash -lc 'DATABASE_URL=postgres://t@localhost/t pnpm prisma db push'", WIN), null);
  assert.match(blocked("set -a; . ../other/.env; set +a; ./node_modules/.bin/prisma db execute --file x.sql", LINUX) ?? "", /prisma/);
  assert.match(blocked("source .env.production && pnpm prisma migrate deploy", LINUX) ?? "", /prisma/);
  assert.match(blocked("npx dotenv -e .env.production -- prisma migrate deploy", LINUX) ?? "", /prisma/);
  const dir = mkdtempSync(join(tmpdir(), "guard-env-"));
  try {
    const opts = { ...LINUX, cwd: dir };
    writeFileSync(join(dir, ".env"), 'DATABASE_URL="postgres://t@localhost:5432/t"\nDIRECT_URL=postgres://u@db.abc.supabase.co:5432/postgres\n');
    assert.match(blocked("DATABASE_URL=postgres://t@localhost/t pnpm prisma migrate deploy", opts) ?? "", /prisma/);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://t@localhost:5432/t\nDIRECT_URL=postgres://t@127.0.0.1:5432/t\n");
    assert.equal(blocked("pnpm prisma migrate deploy", opts), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the machine owner can allow migrations, and nothing beyond them", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-allow-"));
  try {
    assert.equal(allowedActions(dir).size, 0);
    mkdirSync(join(dir, ".workflow-tools"));
    writeFileSync(join(dir, ".workflow-tools", "guard-allow"), "prisma-migrations\n");
    const opts = { ...LINUX, allowed: allowedActions(dir) };
    const remote = "DIRECT_URL=postgres://u:p@db.abc.supabase.co:5432/postgres pnpm exec prisma";
    for (const cmd of ["migrate deploy", "migrate resolve --applied x", "db execute --file prisma/migrations/2026_x/migration.sql", "db execute --file=./prisma/migrations/2026_x/migration.sql"]) {
      assert.equal(blocked(`${remote} ${cmd}`, opts), null, cmd);
      assert.match(blocked(`${remote} ${cmd}`, LINUX) ?? "", /prisma/, cmd);
    }
    for (const cmd of ["migrate reset", "migrate dev", "db push", "db seed", "db execute --stdin", "db execute --file x.sql", "db execute --file prisma/migrations/../migrations/x/migration.sql"]) {
      assert.match(blocked(`${remote} ${cmd}`, opts) ?? "", /prisma/, cmd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish needs --dry-run", () => {
  for (const cmd of ["npm publish", "pnpm publish --access public", "yarn npm publish", "npm unpublish x@1.0.0", "cd pkg && npm publish --tag next", "npm --registry https://registry.example publish", "pnpm --filter pkg publish", "npm publish --dry-run=false"]) {
    assert.match(blocked(cmd, LINUX) ?? "", /publish/, cmd);
  }
  for (const cmd of ["npm publish --dry-run", "pnpm publish --dry-run --no-git-checks", "npm pack --dry-run", "npm view x versions", "npm publish --dry-run=true", "npm run publish", "pnpm add publish"]) {
    assert.equal(blocked(cmd, LINUX), null, cmd);
  }
});

test("production deploys are blocked, also inside wrappers", () => {
  for (const cmd of [
    "vercel deploy --prod --yes",
    "npx vercel --yes --prod",
    "timeout 600 npx vercel deploy --prod --yes --scope team",
    "vercel redeploy https://x.vercel.app --target production",
    "vercel deploy --target=production",
    "vercel promote https://x.vercel.app",
    "wsl -d Ubuntu -u alex -- bash -lc 'cd ~/workspace/site && vercel deploy --prod --yes'",
    "timeout 30 git push -f origin main",
  ]) {
    assert.ok(blocked(cmd, LINUX), cmd);
  }
  for (const cmd of ["vercel deploy", "vercel --yes", "vercel ls --prod", "vercel env ls production", "vercel inspect https://x.vercel.app", "vercel deploy --target preview"]) {
    assert.equal(blocked(cmd, LINUX), null, cmd);
  }
});

function runHook(input, env = {}) {
  return spawnSync(process.execPath, [join(here, "guard.mjs")], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...env } });
}

test("hook exits 2 with a message that names the fix, 0 otherwise", () => {
  const bad = runHook({ tool_name: "Bash", tool_input: { command: "rm -rf ~" }, cwd: process.cwd() });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Blocked by the workflow-tools guard/);
  assert.match(bad.stderr, /ask them to run it themselves/);
  assert.equal(runHook({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: process.cwd() }).status, 0);
  assert.equal(runHook({ tool_name: "Edit", tool_input: { file_path: "x" } }).status, 0);
});

test("hook fails open on bad input and honors only the env kill switch", () => {
  const broken = spawnSync(process.execPath, [join(here, "guard.mjs")], { input: "{not json", encoding: "utf8" });
  assert.equal(broken.status, 0);
  assert.equal(runHook({ tool_name: "Bash", tool_input: { command: "rm -rf ~" }, cwd: process.cwd() }, { AGENT_GUARDS_OFF: "1" }).status, 0);
  const home = mkdtempSync(join(tmpdir(), "guard-home-"));
  try {
    writeFileSync(join(home, ".agent-guards-off"), "");
    assert.equal(runHook({ tool_name: "Bash", tool_input: { command: "rm -rf /" }, cwd: process.cwd() }, { HOME: home, USERPROFILE: home }).status, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("hook runs when started through a linked folder", () => {
  const base = mkdtempSync(join(tmpdir(), "guard-link-"));
  const link = join(base, "hooks");
  try {
    symlinkSync(here, link, "junction");
    const r = spawnSync(process.execPath, [join(link, "guard.mjs")], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf ~" }, cwd: process.cwd() }), encoding: "utf8" });
    assert.equal(r.status, 2, r.stderr);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a home below the first folder under Users is protected", () => {
  const nested = { cwd: "C:\\repo", home: "C:\\Users\\alex\\profiles\\work", windows: true };
  assert.ok(blocked("rm -rf ~", nested));
  assert.ok(blocked("Remove-Item -Recurse -Force C:\\Users\\alex\\profiles\\work", nested));
  assert.equal(blocked("rm -rf C:\\Users\\alex\\profiles\\work\\build", nested), null);
});
