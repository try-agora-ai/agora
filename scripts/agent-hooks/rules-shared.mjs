import { homedir } from "node:os";
import { baseName } from "./shell.mjs";

/** Programs whose arguments are only ever text, so a command named among them is not being run. */
const TEXT_ONLY = new Set([
  "echo",
  "printf",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "cat",
  "less",
  "head",
  "tail",
  "wc",
  "man",
  "which",
  "type",
  "jq",
  "awk",
]);

export const isTextOnly = (program) => TEXT_ONLY.has(program);

/**
 * Splits arguments into positionals and flags, given which flags (without dashes) take a value. `--help` given as the
 * value of another flag stays a value, since that command does run.
 */
export function readArgs(words, valueFlags = []) {
  const positional = [];
  const flags = new Map();
  const add = (name, word) => flags.set(name, [...(flags.get(name) ?? []), word]);
  for (let i = 0; i < words.length; i += 1) {
    const { value } = words[i];
    if (value === "--") {
      positional.push(...words.slice(i + 1));
      break;
    }
    const long = /^--([^=]+)(?:=(.*))?$/s.exec(value);
    const short = /^-([a-zA-Z])(.*)$/s.exec(value);
    if (long) {
      if (long[2] !== undefined) add(long[1], { value: long[2], dynamic: words[i].dynamic, attached: true });
      else if (valueFlags.includes(long[1]) && words[i + 1]) add(long[1], words[++i]);
      else add(long[1], { value: "", dynamic: false });
    } else if (short && valueFlags.includes(short[1])) {
      if (short[2]) add(short[1], { value: short[2], dynamic: words[i].dynamic });
      else if (words[i + 1]) add(short[1], words[++i]);
    } else if (short) {
      add(short[1], { value: short[2], dynamic: false });
    } else {
      positional.push(words[i]);
    }
  }
  const values = (...names) => names.flatMap((name) => flags.get(name) ?? []);
  /** Whether this exact boolean flag was given: `--dry-run=false` does not count. */
  const given = (...names) => values(...names).some((word) => !word.attached && word.value === "");
  return { positional, values, given };
}

/** Where `name` runs in this command: anywhere, so `timeout 5 gh` and `bunx wrangler` count, but never as plain text. */
export function programIndex(words, name) {
  const first = baseName(words[0]?.value ?? "");
  if (isTextOnly(first)) return -1;
  if (first === name) return 0;
  return words.findIndex((word) => baseName(word.value) === name);
}

/**
 * A path as the shell will write it, with a leading `~`, `$HOME` or `$XDG_STATE_HOME` expanded from `env`. Those are how
 * the mutation receipts folder is spelled (#973); anything else dynamic is left as it is.
 */
export function expandHome(path, env = process.env) {
  const home = env.HOME ?? homedir();
  return path
    .replace(/^~(?=\/|$)/, home)
    .replace(/^\$(?:\{HOME\}|HOME(?!\w))/, home)
    .replace(/^\$(?:\{XDG_STATE_HOME\}|XDG_STATE_HOME(?!\w))/, env.XDG_STATE_HOME ?? "");
}
