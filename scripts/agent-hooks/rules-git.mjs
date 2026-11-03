import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { programIndex, readArgs } from "./rules-shared.mjs";

// ADR-0087: the hooks are the part that holds for every process, so turning them off is itself refused.

const HOOKS_FIX =
  "Fix what the hook reports and run the command again. To restore the hooks after a change, run `bun install` (ADR-0087).";
const NO_VERIFY_BLOCK = { reason: "--no-verify skips the checks that this gate exists to run.", fix: HOOKS_FIX };
const HOOKS_OFF_BLOCK = { reason: "this command turns the versioned git hooks off.", fix: HOOKS_FIX };

const GIT_VALUE_GLOBALS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const COMMIT_VALUE_LONG = new Set(["--message", "--file", "--template", "--author", "--date", "--reuse-message"]);
/** Short commit flags that take a value, attached or as the next word. */
const COMMIT_VALUE_SHORT = "mFcCt";
/** Short commit flags whose value, if any, is only ever attached (`-uno`, `-Skey`). */
const COMMIT_ATTACHED_SHORT = "uS";
const PUSH_VALUES = ["o", "push-option", "repo", "receive-pack", "exec", "force-with-lease"];

/** git accepts any unambiguous start of a long flag, so `--no-veri` is `--no-verify`. */
const isNoVerify = (value) => value.length >= "--no-ve".length && "--no-verify".startsWith(value);

function gitParts(words, at, cwd) {
  let index = at + 1;
  let directory = cwd;
  const configs = [];
  while (index < words.length && words[index].value.startsWith("-")) {
    const { value } = words[index];
    if (GIT_VALUE_GLOBALS.has(value)) {
      if (value === "-C" && words[index + 1]) directory = resolve(directory, words[index + 1].value);
      if (value === "-c" && words[index + 1]) configs.push(words[index + 1].value);
      index += 2;
    } else {
      if (value.startsWith("-c")) configs.push(value.slice(2));
      index += 1;
    }
  }
  return { subcommand: words[index]?.value, args: words.slice(index + 1), directory, configs };
}

function checkHooksActive(directory, ctx) {
  const top = ctx.git(["rev-parse", "--show-toplevel"], directory);
  if (top.status !== 0) return null;
  // Another repository, or a branch from before these hooks, has nothing to enforce here.
  if (!existsSync(join(top.stdout.trim(), ".githooks", "pre-push"))) return null;
  const configured = ctx.git(["config", "core.hooksPath"], directory);
  if (configured.status === 0 && configured.stdout.trim() === ".githooks") return null;
  return { reason: "the versioned git hooks are not active in this checkout.", fix: HOOKS_FIX };
}

function readCommitFlags(args) {
  const flags = { bypass: false, dryRun: false, allFiles: false, hasPaths: false };
  for (let i = 0; i < args.length; i += 1) {
    const { value } = args[i];
    if (value === "--") {
      flags.hasPaths ||= i + 1 < args.length;
      break;
    }
    if (isNoVerify(value)) flags.bypass = true;
    else if (value === "--dry-run") flags.dryRun = true;
    else if (value === "--all") flags.allFiles = true;
    else if (COMMIT_VALUE_LONG.has(value)) i += 1;
    else if (/^-[a-zA-Z]/.test(value)) {
      for (let at = 1; at < value.length; at += 1) {
        const letter = value[at];
        if (COMMIT_ATTACHED_SHORT.includes(letter)) break;
        if (COMMIT_VALUE_SHORT.includes(letter)) {
          if (at === value.length - 1) i += 1;
          break;
        }
        if (letter === "n") flags.bypass = true;
        if (letter === "a") flags.allFiles = true;
      }
    } else if (!value.startsWith("-")) flags.hasPaths = true;
  }
  return flags;
}

function checkCommit(args, directory, ctx) {
  const { bypass, dryRun, allFiles, hasPaths } = readCommitFlags(args);
  if (dryRun) return null;
  if (bypass) return NO_VERIFY_BLOCK;
  const inactive = checkHooksActive(directory, ctx);
  if (inactive) return inactive;
  const findings = ctx.stagedSecrets(directory, { includeUnstaged: allFiles || hasPaths });
  if (findings.length === 0) return null;
  const places = findings.map(({ file, line, kind }) => `${file}:${line} (${kind})`).join(", ");
  return {
    reason: `what looks like a secret is about to be committed: ${places}.`,
    fix: "Move the value to an environment variable or to `.env`, which git ignores. A fake value in a test is built at run time, so it never appears whole in the source.",
  };
}

function checkPush(args, directory, ctx) {
  if (readArgs(args, PUSH_VALUES).given("dry-run", "n")) return null;
  if (args.some((word) => isNoVerify(word.value))) return NO_VERIFY_BLOCK;
  return checkHooksActive(directory, ctx);
}

export function checkGit({ words, assignments }, cwd, ctx) {
  const forged = [...assignments, ...words.map((word) => word.value)].some((text) =>
    /^GIT_CONFIG\w*=.*core\.hookspath/i.test(text),
  );
  if (forged) return HOOKS_OFF_BLOCK;
  const at = programIndex(words, "git");
  if (at === -1) return null;
  const { subcommand, args, directory, configs } = gitParts(words, at, cwd);
  if (configs.some((config) => /^core\.hookspath/i.test(config))) return HOOKS_OFF_BLOCK;
  if (subcommand === "config") {
    const named = args.findIndex((word) => /^core\.hookspath$/i.test(word.value));
    if (named === -1) return null;
    const setsValue = args.length > named + 1;
    const writes = args.some((word) =>
      /^--(unset|unset-all|add|replace-all|edit|remove-section|rename-section)$/.test(word.value),
    );
    return setsValue || writes
      ? { reason: "this command changes where the versioned git hooks live.", fix: HOOKS_FIX }
      : null;
  }
  if (subcommand === "merge" || subcommand === "pull") {
    return args.some((word) => isNoVerify(word.value)) ? NO_VERIFY_BLOCK : null;
  }
  if (subcommand === "push") return checkPush(args, directory, ctx);
  return subcommand === "commit" ? checkCommit(args, directory, ctx) : null;
}
