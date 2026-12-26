const ASSIGN = /(?:^|[\s;&(])(\w+)=("[^"\n]*"|'[^'\n]*'|[^\s;&"']+)/g;
const FUNCTION = /(?:^|[\s;&])(?:function\s+)?(\w+)\s*\(\)\s*\{((?:[^}]|\$\{[^}]*\}){0,600})\}/g;

export function resolveQuiet(command) {
  if (!command.includes("quiet-run")) return command;
  let out = command;
  for (const [, name, quoted] of command.matchAll(ASSIGN)) {
    const value = quoted.replace(/^["']|["']$/g, "");
    if (!value.includes("quiet-run.mjs")) continue;
    const use = new RegExp(`"\\$\\{?${name}\\}?"|\\$\\{${name}\\}|\\$${name}(?!\\w)`, "g");
    out = out.replace(use, () => value);
  }
  for (const [, name, body] of out.matchAll(FUNCTION)) {
    const script = /node\s+"?[^\s"]*quiet-run\.mjs/.exec(body);
    if (!script) continue;
    const call = new RegExp(`(^|[\\n;&(|]\\s*)${name}(?=\\s+[^\\s(])`, "g");
    out = out.replace(call, (_, lead) => `${lead}${script[0].replace('"', "")} --`);
  }
  return out;
}
