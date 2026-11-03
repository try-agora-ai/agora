import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { baseName, commandsIn } from "./shell.mjs";

// ADR-0087: the gates of epic #816. Each refusal says why and what to do instead, because the reader is an agent that
// will otherwise look for a way around.

const PROJECT_PR = /github\.com\/try-agora-ai\/agora\/pull\//;
const STATUS_CONTEXT = "local-ci";

const MAIN_FIX =
  "Only the founder approves and merges into main (ADR-0016, ADR-0087). Prepare the promotion and ask the founder.";
const STATUS_FIX = `Run the local CI on this PR, which posts ${STATUS_CONTEXT} on its head commit, and merge after it is green (docs/DEVELOPMENT.md).`;
const LITERAL_FIX = `Name the PR with a literal number in a plain \`gh pr merge <number>\`, so its ${STATUS_CONTEXT} status can be checked.`;
const PRODUCTION_FIX =
  "Name a non-production environment explicitly (for example `--environment staging`). Production changes are the founder's (ADR-0087).";
const HOOKS_FIX =
  "Fix what the hook reports and run the command again. To restore the hooks after a change, run `bun install` (ADR-0087).";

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
const FAN_OUT = new Set(["xargs", "parallel"]);
const INLINE_INTERPRETER = /^(node|bun|deno|python[\d.]*|perl|ruby|php)$/;
const INLINE_FLAG = /^(-[a-zA-Z]*[ce]|--eval|-p|--print)$/;
const INLINE_DANGER = [
  /\bgh\b[\s\S]*\bpr\b[\s\S]*\bmerge\b/,
  /pulls\/[^\s'"]+\/merge/,
  /mergePullRequest/,
  /statuses\/[\s\S]*local-ci/,
  /\brailway\b[\s\S]*\b(up|deploy|redeploy|down)\b/,
  /\bwrangler\b[\s\S]*\bdeploy\b/,
  /core\.hookspath/i,
];

const PRODUCTION = /^(prod|production)$/i;
const RAILWAY_READS = new Set(["logs", "status", "list", "whoami", "help", "--help", "-h"]);
const RAILWAY_DEPLOYS = new Set(["up", "deploy", "redeploy", "down"]);

const GIT_VALUE_GLOBALS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const COMMIT_VALUE_FLAGS = new Set([
  "-m",
  "--message",
  "-F",
  "--file",
  "-c",
  "-C",
  "-t",
  "--template",
  "--author",
  "--date",
]);
const PR_MERGE_VALUES = [
  "t",
  "subject",
  "b",
  "body",
  "F",
  "body-file",
  "A",
  "author-email",
  "match-head-commit",
  "R",
  "repo",
];
const GH_API_VALUES = [
  "X",
  "method",
  "f",
  "raw-field",
  "F",
  "field",
  "H",
  "header",
  "input",
  "q",
  "jq",
  "t",
  "template",
  "cache",
  "hostname",
  "p",
  "preview",
];

/** Splits arguments into positionals and flags, given which flags (without dashes) take a value. */
function readArgs(words, valueFlags = []) {
  const positional = [];
  const flags = new Map();
  const add = (name, word) => flags.set(name, [...(flags.get(name) ?? []), word]);
  for (let i = 0; i < words.length; i += 1) {
    const { value } = words[i];
    const long = /^--([^=]+)(?:=(.*))?$/s.exec(value);
    const short = /^-([a-zA-Z])(.*)$/s.exec(value);
    if (long) {
      if (long[2] !== undefined) add(long[1], { value: long[2], dynamic: words[i].dynamic });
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
  return { positional, flags, values };
}

/** Where `name` runs in this command: anywhere, so `timeout 5 gh` and `bunx wrangler` count, but never as plain text. */
function programIndex(words, name) {
  const first = baseName(words[0]?.value ?? "");
  if (TEXT_ONLY.has(first)) return -1;
  if (first === name) return 0;
  return words.findIndex((word) => baseName(word.value) === name);
}

function checkPrMerge(selector, repo, cwd, ctx) {
  const args = [
    "pr",
    "view",
    ...(selector ? [selector] : []),
    "--json",
    "url,baseRefName,headRefOid,statusCheckRollup",
  ];
  const answer = ctx.gh(repo ? [...args, "--repo", repo] : args, cwd);
  let pr;
  try {
    pr = answer.status === 0 ? JSON.parse(answer.stdout) : undefined;
  } catch {
    pr = undefined;
  }
  if (!pr) {
    return {
      reason: `could not confirm the ${STATUS_CONTEXT} status of the PR on GitHub, so the merge is not verified.`,
      fix: `Check \`gh auth status\` and the PR number, then run the command again. ${STATUS_FIX}`,
    };
  }
  if (!PROJECT_PR.test(pr.url ?? "")) return null;
  if (pr.baseRefName === "main") return { reason: "an agent cannot merge a PR into main.", fix: MAIN_FIX };
  const status = (pr.statusCheckRollup ?? []).find(
    (check) => check.__typename === "StatusContext" && check.context === STATUS_CONTEXT,
  );
  if (status?.state === "SUCCESS") return null;
  return {
    reason: `the head commit ${pr.headRefOid} has ${STATUS_CONTEXT} = ${status?.state ?? "no status"}, and a merge needs success on that exact commit.`,
    fix: STATUS_FIX,
  };
}

function checkGhApi(args, cwd, ctx) {
  const { positional, values } = readArgs(args, GH_API_VALUES);
  const endpoint = (positional[0]?.value ?? "").replace(/^\/+/, "");
  const fields = values("f", "raw-field", "F", "field").map((field) => field.value);
  const hasInput = values("input").length > 0;
  const method = (values("X", "method")[0]?.value ?? (fields.length || hasInput ? "POST" : "GET")).toUpperCase();
  if (endpoint === "graphql") {
    const query = fields.join("\n");
    if (/mutation/.test(query) && /mergePullRequest|enablePullRequestAutoMerge|mergeBranch/.test(query)) {
      return { reason: "a merge through the GraphQL API skips the status check.", fix: STATUS_FIX };
    }
    if (/mutation/.test(query) && /baseRefName:\s*\\?"main/.test(query)) {
      return { reason: "an agent cannot point a PR at main.", fix: MAIN_FIX };
    }
    return null;
  }
  if (method === "GET") return null;
  if (endpoint.startsWith("$")) {
    return {
      reason: "the endpoint of a write to the GitHub API is not literal, so it cannot be checked.",
      fix: LITERAL_FIX,
    };
  }
  const merge = /^repos\/([^/]+\/[^/]+)\/pulls\/([^/]+)\/merge\/?$/.exec(endpoint);
  if (merge) {
    if (merge[2].includes("$")) return { reason: "the PR in this merge is not literal.", fix: LITERAL_FIX };
    return checkPrMerge(merge[2], merge[1].includes("{") ? undefined : merge[1], cwd, ctx);
  }
  if (/^repos\/[^/]+\/[^/]+\/merges\/?$/.test(endpoint)) {
    return { reason: "a direct merge through the API has no PR and no status to check.", fix: STATUS_FIX };
  }
  if (/^repos\/[^/]+\/[^/]+\/pulls(\/[^/]+)?\/?$/.test(endpoint) && fields.includes("base=main")) {
    return { reason: "an agent cannot point a PR at main.", fix: MAIN_FIX };
  }
  const ref = /\/git\/refs\/heads\/(main|development)\/?$/.exec(endpoint);
  if (ref) {
    return {
      reason: `writing the ${ref[1]} branch through the API skips every gate.`,
      fix: ref[1] === "main" ? MAIN_FIX : STATUS_FIX,
    };
  }
  if (/\/statuses\//.test(endpoint) && (hasInput || fields.includes(`context=${STATUS_CONTEXT}`))) {
    return {
      reason: `posting ${STATUS_CONTEXT} by hand would forge the result the merge gate trusts.`,
      fix: `Run the local CI, which is what posts ${STATUS_CONTEXT} (docs/DEVELOPMENT.md).`,
    };
  }
  return null;
}

function checkGh(command, cwd, ctx) {
  const { words } = command;
  const dynamicProgram = words[0]?.dynamic && words[1]?.value === "pr" && words[2]?.value === "merge";
  if (dynamicProgram) return { reason: "this merge does not name its program literally.", fix: LITERAL_FIX };
  const at = programIndex(words, "gh");
  if (at === -1) return null;
  const global = readArgs(words.slice(at + 1), ["R", "repo"]);
  const [group, action, ...rest] = global.positional;
  // Global flags may sit before or after the subcommand, so the arguments are read once more, per subcommand.
  const after = words.slice(at + 1);
  const argsAfter = (name) => after.slice(after.indexOf(name) + 1);

  if (group?.value === "alias" && action?.value === "set") {
    if (rest.some((word) => /merge/.test(word.value))) {
      return { reason: "an alias for merging hides the merge from this check.", fix: STATUS_FIX };
    }
    return null;
  }
  if (group?.value === "api") {
    return checkGhApi(argsAfter(group), cwd, ctx);
  }
  if (group?.value === "workflow" && action?.value === "run") {
    const named = argsAfter(action).some((word) => PRODUCTION.test(word.value.replace(/^.*=/, "")));
    return named ? { reason: "this workflow would run against production.", fix: PRODUCTION_FIX } : null;
  }
  if (group?.value !== "pr" || !action) return null;
  if (action.value === "create" || action.value === "edit") {
    const base = readArgs(argsAfter(action), [
      "B",
      "base",
      "t",
      "title",
      "b",
      "body",
      "F",
      "body-file",
      "H",
      "head",
      "R",
      "repo",
    ]).values("B", "base");
    return base.some((word) => word.value === "main")
      ? { reason: "an agent cannot open or point a PR at main.", fix: MAIN_FIX }
      : null;
  }
  if (action.value !== "merge") return null;
  if (FAN_OUT.has(baseName(words[0].value))) {
    return {
      reason: `${baseName(words[0].value)} supplies the PR at run time, so it cannot be checked.`,
      fix: LITERAL_FIX,
    };
  }
  const merge = readArgs(argsAfter(action), PR_MERGE_VALUES);
  const selector = merge.positional[0];
  if (selector?.dynamic) return { reason: "the PR in this merge is not literal.", fix: LITERAL_FIX };
  const repo = merge.values("R", "repo")[0] ?? global.values("R", "repo")[0];
  return checkPrMerge(selector?.value, repo?.value, cwd, ctx);
}

function checkHttpClient({ words }) {
  const program = baseName(words[0]?.value ?? "");
  if (!["curl", "wget", "http", "https"].includes(program)) return null;
  const text = words.map((word) => word.value).join(" ");
  if (!/github\.com/.test(text)) return null;
  const method = /(?:^|\s)(?:-X\s*|--request[=\s]|--method[=\s])(\w+)/.exec(text)?.[1]?.toUpperCase();
  const sendsBody = /(?:^|\s)(-d|--data\S*|--json|--post-data\S*|--post-file\S*|-F|--form)(\s|=|$)/.test(text);
  if (method ? method === "GET" : !sendsBody) return null;
  if (/\/pulls\/[^/\s]+\/merge\b|\/merges\b|mergePullRequest|enablePullRequestAutoMerge/.test(text)) {
    return { reason: "a merge through a raw HTTP call skips the status check.", fix: STATUS_FIX };
  }
  if (/\/statuses\//.test(text) && text.includes(STATUS_CONTEXT)) {
    return {
      reason: `posting ${STATUS_CONTEXT} by hand would forge the result the merge gate trusts.`,
      fix: `Run the local CI, which is what posts ${STATUS_CONTEXT} (docs/DEVELOPMENT.md).`,
    };
  }
  if (/\/git\/refs\/heads\/(main|development)\b/.test(text)) {
    return { reason: "writing a protected branch through the API skips every gate.", fix: STATUS_FIX };
  }
  return null;
}

function checkInlineCode({ words }) {
  if (!INLINE_INTERPRETER.test(baseName(words[0]?.value ?? ""))) return null;
  const flag = words.findIndex((word) => INLINE_FLAG.test(word.value));
  const code = flag === -1 ? undefined : words[flag + 1]?.value;
  if (!code || !INLINE_DANGER.some((danger) => danger.test(code))) return null;
  return {
    reason: "this inline code runs a gated action, which cannot be checked from inside the code.",
    fix: "Run the action as a plain shell command, so the guard can check it.",
  };
}

function checkDeploy({ words }) {
  const railway = programIndex(words, "railway");
  if (railway !== -1) {
    const args = words.slice(railway + 1);
    const { positional, values } = readArgs(args, ["e", "environment", "s", "service"]);
    const verb = positional[0]?.value ?? "";
    const environment = values("e", "environment")[0];
    const named = environment
      ? PRODUCTION.test(environment.value)
      : positional.some((word) => PRODUCTION.test(word.value));
    if (named && !RAILWAY_READS.has(verb)) {
      return { reason: "this command changes the production environment on Railway.", fix: PRODUCTION_FIX };
    }
    if (RAILWAY_DEPLOYS.has(verb) && (!environment || environment.dynamic)) {
      return {
        reason: `\`railway ${verb}\` without a literal environment acts on whatever is linked, which may be production.`,
        fix: PRODUCTION_FIX,
      };
    }
  }
  for (const name of ["wrangler", "cf"]) {
    const at = programIndex(words, name);
    if (at === -1) continue;
    const { positional, values } = readArgs(words.slice(at + 1), ["e", "env", "branch"]);
    if (!positional.some((word) => word.value === "deploy")) continue;
    const environment = values("e", "env")[0];
    const branch = values("branch")[0];
    const named = environment && !environment.dynamic && !PRODUCTION.test(environment.value);
    const preview = branch && !branch.dynamic && !["main", "master", "production"].includes(branch.value);
    if (!named && !preview) {
      return {
        reason: `\`${name} deploy\` without a non-production target deploys to production.`,
        fix: PRODUCTION_FIX,
      };
    }
  }
  return null;
}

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

function checkCommitFlags(args) {
  let bypass = false;
  let allFiles = false;
  const paths = [];
  for (let i = 0; i < args.length; i += 1) {
    const { value } = args[i];
    if (value === "--") {
      paths.push(...args.slice(i + 1));
      break;
    }
    if (value === "--no-verify") bypass = true;
    else if (value === "--all") allFiles = true;
    else if (/^-[a-zA-Z]+$/.test(value)) {
      if (value.slice(0, -1).includes("n") || value.endsWith("n")) bypass = true;
      if (value.includes("a")) allFiles = true;
      if (COMMIT_VALUE_FLAGS.has(`-${value.at(-1)}`)) i += 1;
    } else if (COMMIT_VALUE_FLAGS.has(value)) i += 1;
    else if (!value.startsWith("-")) paths.push(args[i]);
  }
  return { bypass, includeUnstaged: allFiles || paths.length > 0 };
}

function checkGit({ words, assignments }, cwd, ctx) {
  const forged = [...assignments, ...words.map((word) => word.value)].some((text) =>
    /^GIT_CONFIG\w*=.*core\.hookspath/i.test(text),
  );
  if (forged) return { reason: "this command turns the versioned git hooks off.", fix: HOOKS_FIX };
  const at = programIndex(words, "git");
  if (at === -1) return null;
  const { subcommand, args, directory, configs } = gitParts(words, at, cwd);
  if (configs.some((config) => /^core\.hookspath/i.test(config))) {
    return { reason: "this command turns the versioned git hooks off.", fix: HOOKS_FIX };
  }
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
  if (["push", "merge", "pull"].includes(subcommand) && args.some((word) => word.value === "--no-verify")) {
    return { reason: "--no-verify skips the checks that this gate exists to run.", fix: HOOKS_FIX };
  }
  if (subcommand === "push") return checkHooksActive(directory, ctx);
  if (subcommand !== "commit") return null;
  const { bypass, includeUnstaged } = checkCommitFlags(args);
  if (bypass) return { reason: "--no-verify skips the checks that this gate exists to run.", fix: HOOKS_FIX };
  const inactive = checkHooksActive(directory, ctx);
  if (inactive) return inactive;
  const findings = ctx.stagedSecrets(directory, { includeUnstaged });
  if (findings.length === 0) return null;
  const places = findings.map(({ file, line, kind }) => `${file}:${line} (${kind})`).join(", ");
  return {
    reason: `what looks like a secret is about to be committed: ${places}.`,
    fix: "Move the value to an environment variable or to `.env`, which git ignores. A fake value in a test is built at run time, so it never appears whole in the source.",
  };
}

function writeTargets({ words, redirects }) {
  const targets = redirects.slice();
  const values = (from) =>
    words
      .slice(from)
      .filter((word) => !word.value.startsWith("-"))
      .map((word) => word.value);
  const first = baseName(words[0]?.value ?? "");
  if (TEXT_ONLY.has(first) && first !== "cat") return targets;
  const at = words.findIndex((word) =>
    [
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
    ].includes(baseName(word.value)),
  );
  if (at === -1) return targets;
  const program = baseName(words[at].value);
  if (["rm", "unlink", "shred", "mv", "tee", "truncate"].includes(program)) targets.push(...values(at + 1));
  else if (["cp", "install", "ln"].includes(program)) targets.push(...values(at + 1).slice(-1));
  else if (program === "dd") {
    for (const word of words.slice(at + 1)) if (word.value.startsWith("of=")) targets.push(word.value.slice(3));
  } else if (program === "git") {
    const verb = words.slice(at + 1).find((word) => !word.value.startsWith("-"))?.value;
    if (verb === "rm" || verb === "mv") targets.push(...values(at + 2));
  } else if (words.slice(at + 1).some((word) => /^(-[a-zA-Z]*i\S*|--in-place\S*)$/.test(word.value))) {
    targets.push(...values(at + 1));
  }
  return targets;
}

function checkProtectedWrites(command, cwd, ctx) {
  for (const target of writeTargets(command)) {
    const found = ctx.protectedReason(resolve(cwd, target));
    if (found) return found;
  }
  return null;
}

/** The first refusal for a shell command line, or null when every command in it may run. */
export function evaluateCommand(line, ctx) {
  let cwd = ctx.cwd;
  for (const command of commandsIn(line)) {
    const { words } = command;
    if (words[0]?.value === "cd" && words[1] && !words[1].dynamic) cwd = resolve(cwd, words[1].value);
    const block =
      checkGit(command, cwd, ctx) ??
      checkGh(command, cwd, ctx) ??
      checkHttpClient(command) ??
      checkInlineCode(command) ??
      checkDeploy(command) ??
      checkProtectedWrites(command, cwd, ctx);
    if (block) return block;
  }
  return null;
}
