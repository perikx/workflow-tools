import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { scan, loadPatterns, checkRepo, GENERIC } from "../scripts/check-public.mjs";

test("generic patterns find home paths, tailnet addresses and emails", () => {
  const text = [
    "C:\\Users\\" + "sam\\repo",
    "/home/" + "sam/x and /Users/" + "sam/y",
    "ssh dev@100.101." + "2.3",
    "mail me: sam@" + "company.io",
    "safe: C:\\Users\\alex, /home/alex, user@example.com, 1+x@users.noreply.github.com, postgres://u:p@db.host.io, +@pytest.mark.skip",
  ].join("\n");
  const names = scan(text, GENERIC).map((h) => `${h.line}:${h.name}`);
  assert.deepEqual(names.sort(), ["1:Windows home path", "2:Linux home path", "2:macOS home path", "3:Tailscale address", "4:email address"].sort());
});

test("local patterns are matched literally and without case", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-public-"));
  try {
    const file = path.join(dir, "p.txt");
    fs.writeFileSync(file, "# comment\nAcme.Corp\n\n");
    const hits = scan("we work at acme.corp, not acmeXcorp", loadPatterns(file));
    assert.deepEqual(hits.map((h) => h.match), ["acme.corp"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("files with non-ASCII names and private file names are scanned", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-public-"));
  try {
    execFileSync("git", ["-C", dir, "init", "-q"]);
    fs.writeFileSync(path.join(dir, "pr\u00fcfung.md"), "ssh dev@100.101." + "2.3\n");
    fs.writeFileSync(path.join(dir, "acme-notes.md"), "nothing\n");
    const hits = checkRepo(dir, [...GENERIC, ...scanPatterns("acme")]);
    assert.deepEqual(hits.map((h) => `${h.rel}:${h.line}:${h.name}`).sort(), ["acme-notes.md:0:private pattern", "pr\u00fcfung.md:1:Tailscale address"].sort());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function scanPatterns(word) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-pat-"));
  try {
    fs.writeFileSync(path.join(dir, "p.txt"), `${word}\n`);
    return loadPatterns(path.join(dir, "p.txt"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
