import { resolve } from "node:path";
import { expandHome, isTextOnly, programIndex } from "./rules-shared.mjs";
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

function readsPathspecs(words) {
  for (const { value } of words.slice(2)) {
    if (value === "--") break;
    const option = value.split("=")[0];
    // Git accepts unambiguous long-option abbreviations, including forms that read stdin.
    if (
      option.startsWith("--") &&
      ["--pathspec-from-file", "--pathspec-file-nul"].some((name) => name.startsWith(option))
    )
      return true;
  }
  return false;
}

function allowsSnapshotCleanup(words) {
  let options = true;
  return words.slice(2).every(({ value, dynamic }) => {
    if (dynamic) return false;
    if (options && value === "--") {
      options = false;
      return true;
    }
    if (options && value.startsWith("-")) return /^-[fq]+$/.test(value) || value === "--force" || value === "--quiet";
    return !value.startsWith(":") && !/[*?[\]]/.test(value);
  });
}

export function checkProtectedWrites(command, cwd, ctx) {
  // ADR-0114: --seed skips unproven changes; normal nightly runs write their own baseline without this flag.
  const mutationAt = programIndex(command.words, "mutation-nightly.mjs");
  if (mutationAt !== -1 && command.words[mutationAt + 1]?.value === "--seed") {
    return {
      reason:
        "seeding the mutation baseline manually skips changes the nightly mutation has not proven yet (ADR-0114).",
      fix: "Only the founder may run `node scripts/mutation-nightly.mjs --seed [ref]`. Let `bun run ci:nightly` maintain the baseline during a normal nightly run.",
    };
  }
  const gitAt = programIndex(command.words, "git");
  const gitWords = gitAt === -1 ? [] : command.words.slice(gitAt);
  const directGitRemove = command.words[0]?.value === "git" && command.words[1]?.value === "rm";
  if (gitWords[1]?.value === "rm" && readsPathspecs(gitWords)) {
    return {
      reason: "git rm reads deletion targets from another source, so the migration cleanup cannot verify them.",
      fix: "Use `git rm -fq -- <literal branch files>` and follow docs/DEVELOPMENT.md, 'Número repetido de migration ou de ADR'. Do not use pathspec files or stdin.",
    };
  }
  const gitRemove = directGitRemove && allowsSnapshotCleanup(command.words);
  for (const { path, removes } of writeTargets(command)) {
    const found = ctx.protectedReason(resolve(cwd, expandHome(path, ctx.env)), {
      removes,
      gitRemove: removes && gitRemove,
    });
    if (found) return found;
  }
  return null;
}
