import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const isWin = process.platform === "win32";

export function normalize(p) {
  return path.resolve(String(p).replace(/^\\\\\?\\/, "")).replace(/[\\/]+$/, "");
}

export function samePath(a, b) {
  return isWin ? normalize(a).toLowerCase() === normalize(b).toLowerCase() : normalize(a) === normalize(b);
}

export function posix(p) {
  return p.split(path.sep).join("/");
}

export function sha256(text) {
  return crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

export function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

export function linkTarget(p) {
  try {
    return normalize(path.resolve(path.dirname(p), fs.readlinkSync(p)));
  } catch {
    return null;
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function writeAtomic(file, text) {
  const st = lstatOrNull(file);
  if (st && !st.isFile()) throw new Error(`${file} is not a regular file. Refusing to replace it.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.workflow-tools-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { flag: "wx" });
  if (st && !isWin) fs.chmodSync(tmp, st.mode & 0o7777);
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (attempt < 5 && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES")) {
        sleep(100);
        continue;
      }
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  }
}

export function makeDirLink(target, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(target, dest, isWin ? "junction" : "dir");
}

export function removeLink(dest) {
  const st = lstatOrNull(dest);
  if (!st) return;
  if (!st.isSymbolicLink()) throw new Error(`${dest} is not a link. Refusing to remove it.`);
  try {
    fs.unlinkSync(dest);
  } catch (e) {
    if (!isWin || (e.code !== "EPERM" && e.code !== "EISDIR")) throw e;
    fs.rmdirSync(dest);
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function decodeText(buf) {
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    return { error: "is UTF-16. Save it as UTF-8, then run again" };
  }
  let text;
  try {
    text = decoder.decode(buf);
  } catch {
    return { error: "is not valid UTF-8. Save it as UTF-8, then run again" };
  }
  const bom = text.startsWith("\ufeff") ? "\ufeff" : "";
  return { text: text.slice(bom.length), bom };
}
