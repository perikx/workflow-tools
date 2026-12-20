import {randomBytes, randomUUID} from "node:crypto";
import {mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {sha256, writeAtomic} from "./fsutil.mjs";
import {CLIS} from "./install.mjs";

const rejected = "Invalid, expired or used code. Get a new code on the main computer.";

function device({id, name, role}) {
  if (typeof id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ||
      typeof name !== "string" || !/^[a-zA-Z0-9_.-]{1,253}$/.test(name) ||
      !["main", "worker", "laptop"].includes(role)) throw Error("Invalid device.");
  return {id, name, role};
}

function agents(list) {
  if (!Array.isArray(list) || list.length > CLIS.length || !list.every(id => CLIS.includes(id)))
    throw Error("Invalid agent list.");
  return [...new Set(list)];
}

export function invite(dir, main, share, now = Date.now()) {
  if (main.role !== "main" || !agents(share).every(id => main.agents.includes(id)))
    throw Error("Choose agents on the main computer first.");
  const code = randomBytes(16).toString("hex");
  const folder = join(dir, "invitations");
  mkdirSync(folder, {recursive:true, mode:0o700});
  writeFileSync(join(folder, sha256(code)), JSON.stringify({
    owner:main.id, expires:now + 300000, agents:share,
  }), {flag:"wx", mode:0o600});
  return code.match(/.{4}/g).join(" ");
}

export function remember(dir, peer) {
  const validated = device(peer);
  writeAtomic(join(dir, "devices", validated.id + ".json"), JSON.stringify(validated));
}

export function devices(dir) {
  const folder = join(dir, "devices");
  let files;
  try { files = readdirSync(folder); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return files.filter(file => file.endsWith(".json")).map(file =>
    device(JSON.parse(readFileSync(join(folder, file), "utf8"))));
}

function normalize(code) {
  const value = String(code).replace(/\s/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(value)) throw Error(rejected);
  return value;
}

export function redeem(dir, main, request, now = Date.now()) {
  const peer = device(request.peer);
  if (main.role !== "main" || peer.role === "main" || main.id === peer.id) throw Error(rejected);
  const ticket = join(dir, "invitations", sha256(normalize(request.code)));
  const claimed = ticket + "." + randomUUID();
  try { renameSync(ticket, claimed); }
  catch (error) {
    if (error.code === "ENOENT") throw Error(rejected);
    throw error;
  }
  try {
    const data = JSON.parse(readFileSync(claimed, "utf8"));
    if (data.owner !== main.id || !Number.isFinite(data.expires) || now >= data.expires ||
        !agents(data.agents).every(id => main.agents.includes(id))) throw Error(rejected);
    const reply = {peer:device(main), agents:peer.role === "worker" ? [] : data.agents};
    remember(dir, peer);
    return reply;
  } finally { unlinkSync(claimed); }
}

export function connect(host, code, profile, ssh = spawnSync) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,252}$/.test(host)) throw Error("Use a trusted SSH alias.");
  const request = {code:normalize(code), peer:device(profile)};
  const result = ssh("ssh", ["-T", "-a", "-x", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=8", "-o", "ControlPath=none",
    host, "node workspace/workflow-tools/workflow.mjs receive"],
    {input:JSON.stringify(request), encoding:"utf8", timeout:15000, maxBuffer:16384});
  if (result.status !== 0) throw Error(result.status === 3 ? rejected :
    "Cannot connect. Check the SSH key, host key and default checkout on the main computer.");
  const reply = JSON.parse(result.stdout);
  const peer = device(reply.peer);
  if (peer.role !== "main" || peer.id === profile.id) throw Error("Unexpected main computer.");
  return {peer, agents:agents(reply.agents)};
}
