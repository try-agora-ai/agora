import { resolve } from "node:path";
import { isTextOnly } from "./rules-shared.mjs";
import { baseName } from "./shell.mjs";

const WRITERS = [
  "rm",
  "unlink",
  "shred",
  "mv",
  "cp",
  "install",
  "ln",
  "tee",
  "truncate",
  "sed",
  "perl",
  "ruby",
  "dd",
  "git",
];

/** What a shell command writes to or takes away. A removal also takes what a folder holds, so the two stay apart. */
function writeTargets({ words, redirects }) {
  const written = redirects.slice();
  const removed = [];
  const values = (from) =>
    words
      .slice(from)
      .filter((word) => !word.value.startsWith("-"))
      .map((word) => word.value);
  const moved = (list) => {
    removed.push(...list.slice(0, -1));
    written.push(...list.slice(-1));
  };
  const first = baseName(words[0]?.value ?? "");
  const at =
    isTextOnly(first) && first !== "cat" ? -1 : words.findIndex((word) => WRITERS.includes(baseName(word.value)));
  const program = at === -1 ? undefined : baseName(words[at].value);
  if (program === "rm" || program === "unlink" || program === "shred") removed.push(...values(at + 1));
  else if (program === "mv") moved(values(at + 1));
  else if (program === "tee" || program === "truncate") written.push(...values(at + 1));
  else if (program === "cp" || program === "install" || program === "ln") written.push(...values(at + 1).slice(-1));
  else if (program === "dd") {
    for (const word of words.slice(at + 1)) if (word.value.startsWith("of=")) written.push(word.value.slice(3));
  } else if (program === "git") {
    const verb = words.slice(at + 1).find((word) => !word.value.startsWith("-"))?.value;
    if (verb === "rm") removed.push(...values(at + 2));
    if (verb === "mv") moved(values(at + 2));
  } else if (program && words.slice(at + 1).some((word) => /^(-[a-zA-Z]*i\S*|--in-place\S*)$/.test(word.value))) {
    written.push(...values(at + 1));
  }
  return [...removed.map((path) => ({ path, removes: true })), ...written.map((path) => ({ path, removes: false }))];
}

export function checkProtectedWrites(command, cwd, ctx) {
  const gitRemove = command.words[0]?.value === "git" && command.words[1]?.value === "rm";
  for (const { path, removes } of writeTargets(command)) {
    const found = ctx.protectedReason(resolve(cwd, path), { removes, gitRemove: removes && gitRemove });
    if (found) return found;
  }
  return null;
}
