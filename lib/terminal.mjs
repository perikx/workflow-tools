import {emitKeypressEvents, cursorTo, moveCursor, clearScreenDown} from "node:readline";
import {stdin, stdout} from "node:process";

export class Cancelled extends Error {}

export function terminal(input = stdin, output = stdout) {
  if (!input.isTTY || !output.isTTY) throw Error("Run setup in an interactive terminal.");
  emitKeypressEvents(input);
  const keys = [];
  let receive;
  const onKey = (text, key) => {
    const event = {text, ...key};
    if (receive) {
      const next = receive;
      receive = null;
      next(event);
    } else keys.push(event);
  };
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.on("keypress", onKey);
  input.resume();
  async function read() {
    const key = keys.shift() ?? await new Promise(resolve => { receive = resolve; });
    if (key.name === "escape" || (key.ctrl && key.name === "c")) throw new Cancelled();
    return key;
  }
  let rows = 0;
  function paint(lines) {
    cursorTo(output, 0);
    if (rows) moveCursor(output, 0, -rows);
    clearScreenDown(output);
    output.write(lines.map(line => line.slice(0, Math.max(12, output.columns - 1))).join("\n"));
    rows = lines.length - 1;
  }
  function finish(line) {
    paint([line]);
    output.write("\n");
  }
  async function choose(title, items, initial, multiple = false) {
    const ids = Object.keys(items);
    const selected = new Set(multiple ? initial : []);
    let focus = multiple ? 0 : Math.max(0, ids.indexOf(initial));
    for (;;) {
      const size = Math.max(1, (output.rows || 24) - 4);
      const start = Math.max(0, focus - size + 1);
      const lines = ids.slice(start, start + size).map(id => {
        const mark = multiple ? (selected.has(id) ? "[x] " : "[ ] ") : "";
        return (ids[focus] === id ? "> " : "  ") + mark + items[id];
      });
      paint([title, ...lines, multiple ? "Up/down  Space to select  Enter  Esc to cancel" : "Up/down  Enter  Esc to cancel"]);
      const key = await read();
      if (key.name === "up") focus = Math.max(0, focus - 1);
      if (key.name === "down") focus = Math.min(ids.length - 1, focus + 1);
      const id = ids[focus];
      if (multiple && key.name === "space") {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
      }
      if (key.name === "return" || key.name === "enter") {
        const list = ids.filter(k => selected.has(k));
        finish(title + "  " + (multiple ? list.map(k => items[k]).join(", ") || "None" : items[id]));
        return multiple ? list : id;
      }
    }
  }
  async function field(label, hidden = false) {
    let value = "";
    for (;;) {
      paint([label, (hidden ? "*".repeat(value.length) : value).slice(1 - output.columns)]);
      const key = await read();
      if (key.name === "return" || key.name === "enter") {
        finish(label + (hidden ? "" : "  " + value));
        return value.trim();
      }
      if (key.name === "backspace") value = value.slice(0, -1);
      else if (key.text && !/[\x00-\x1f\x7f]/.test(key.text)) value += key.text;
    }
  }
  return {
    choose, field,
    async confirm(label) {
      return await choose(label, {no: "Cancel", yes: "Continue"}, "no") === "yes";
    },
    close() {
      if (rows) finish("");
      input.off("keypress", onKey);
      input.setRawMode(wasRaw);
      input.pause();
    },
  };
}
