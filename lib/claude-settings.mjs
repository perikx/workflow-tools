import { isDeepStrictEqual } from "node:util";

const DENY_COMMANDS = [
  "vercel --prod*",
  "vercel deploy*--prod*",
  "vercel deploy*--target*production*",
  "vercel -*--prod*",
  "vercel -*--target*production*",
  "vercel redeploy*--target*production*",
  "npx vercel --prod*",
  "npx vercel deploy*--prod*",
  "pnpm dlx vercel --prod*",
  "pnpm dlx vercel deploy*--prod*",
  "pnpm exec vercel --prod*",
  "pnpm exec vercel deploy*--prod*",
  "vercel promote*",
  "vercel rollback*",
  "vercel rm *",
  "vercel remove *",
  "vercel env rm*",
  "netlify deploy --prod*",
  "netlify deploy * --prod*",
  "fly deploy*",
  "flyctl deploy*",
  "gh repo delete*",
  "gh repo edit *--visibility*",
  "gh secret set*",
  "gh secret delete*",
  "gh secret remove*",
  "git push --mirror*",
  "git push * --mirror*",
  "git stash clear*",
];

const DENY_READS = [
  "Read(~/.ssh/*_ed25519)",
  "Read(~/.ssh/*_rsa)",
  "Read(~/.ssh/*_ecdsa)",
  "Read(~/.ssh/*_dsa)",
  "Read(~/.ssh/*.pem)",
  "Read(~/.ssh/*.key)",
  "Read(~/.aws/**)",
  "Read(~/.gnupg/**)",
  "Read(//**/.env.production)",
  "Read(//**/.env.production.local)",
];

export const DENY = [
  ...["Bash", "PowerShell"].flatMap((tool) => DENY_COMMANDS.map((cmd) => `${tool}(${cmd})`)),
  ...DENY_READS,
];

export function desiredHooks(hooksDir) {
  const hook = (script) => ({ type: "command", command: "node", args: [`${hooksDir}/${script}`], timeout: 10 });
  return [
    { event: "PreToolUse", matcher: "Bash|PowerShell", hook: hook("guard.mjs") },
    { event: "Stop", matcher: undefined, hook: hook("stop-check.mjs") },
  ];
}

function groupsOf(settings, event) {
  const hooks = settings.hooks;
  if (hooks === undefined) return [];
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) throw new Error("settings.hooks is not an object");
  const groups = hooks[event];
  if (groups === undefined) return [];
  if (!Array.isArray(groups)) throw new Error(`settings.hooks.${event} is not a list`);
  return groups;
}

function hasHook(settings, { event, matcher, hook }) {
  return groupsOf(settings, event).some(
    (g) => g && g.matcher === matcher && Array.isArray(g.hooks) && g.hooks.some((h) => isDeepStrictEqual(h, hook)),
  );
}

function denyList(settings) {
  const perms = settings.permissions;
  if (perms === undefined) return [];
  if (!perms || typeof perms !== "object" || Array.isArray(perms)) throw new Error("settings.permissions is not an object");
  if (perms.deny === undefined) return [];
  if (!Array.isArray(perms.deny)) throw new Error("settings.permissions.deny is not a list");
  return perms.deny;
}

export function validate(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("settings is not a JSON object");
  groupsOf(settings, "PreToolUse");
  groupsOf(settings, "Stop");
  denyList(settings);
}

function sameHook(a, b) {
  return a.event === b.event && a.matcher === b.matcher && isDeepStrictEqual(a.hook, b.hook);
}

export function mergeOwned(a, b) {
  const hooks = [...(a?.hooks ?? [])];
  for (const h of b?.hooks ?? []) if (!hooks.some((o) => sameHook(o, h))) hooks.push(h);
  return { hooks, deny: [...new Set([...(a?.deny ?? []), ...(b?.deny ?? [])])] };
}

export function removeOwned(settings, owned) {
  const out = structuredClone(settings);
  for (const { event, matcher, hook } of owned.hooks ?? []) {
    const groups = groupsOf(out, event);
    const kept = [];
    for (const g of groups) {
      if (g && g.matcher === matcher && Array.isArray(g.hooks) && g.hooks.some((h) => isDeepStrictEqual(h, hook))) {
        const rest = g.hooks.filter((h) => !isDeepStrictEqual(h, hook));
        if (rest.length) kept.push({ ...g, hooks: rest });
      } else {
        kept.push(g);
      }
    }
    if (kept.length) out.hooks[event] = kept;
    else if (out.hooks) delete out.hooks[event];
  }
  if (out.hooks && typeof out.hooks === "object" && Object.keys(out.hooks).length === 0) delete out.hooks;
  const ownedDeny = new Set(owned.deny ?? []);
  if (ownedDeny.size && Array.isArray(out.permissions?.deny)) {
    out.permissions.deny = out.permissions.deny.filter((d) => !ownedDeny.has(d));
    if (out.permissions.deny.length === 0) delete out.permissions.deny;
    if (Object.keys(out.permissions).length === 0) delete out.permissions;
  }
  return out;
}

export function applyManaged(settings, owned, hooksDir) {
  const wanted = desiredHooks(hooksDir);
  const stale = {
    hooks: (owned.hooks ?? []).filter((o) => !wanted.some((w) => sameHook(w, o))),
    deny: (owned.deny ?? []).filter((d) => !DENY.includes(d)),
  };
  const out = removeOwned(settings, stale);
  const nextOwned = { hooks: [], deny: [] };
  for (const w of wanted) {
    const wasOurs = (owned.hooks ?? []).some((o) => sameHook(o, w));
    if (!hasHook(out, w)) {
      out.hooks ??= {};
      out.hooks[w.event] = [...groupsOf(out, w.event), w.matcher ? { matcher: w.matcher, hooks: [w.hook] } : { hooks: [w.hook] }];
      nextOwned.hooks.push({ event: w.event, matcher: w.matcher, hook: w.hook });
    } else if (wasOurs) {
      nextOwned.hooks.push({ event: w.event, matcher: w.matcher, hook: w.hook });
    }
  }
  const present = new Set(denyList(out));
  const ownedDeny = new Set(owned.deny ?? []);
  for (const d of DENY) {
    if (!present.has(d)) {
      out.permissions ??= {};
      out.permissions.deny = [...denyList(out), d];
      nextOwned.deny.push(d);
    } else if (ownedDeny.has(d)) {
      nextOwned.deny.push(d);
    }
  }
  return { settings: out, owned: nextOwned };
}
