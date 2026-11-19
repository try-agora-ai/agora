import { isTextOnly, programIndex, readArgs } from "./rules-shared.mjs";
import { baseName } from "./shell.mjs";

// ADR-0087, #1148: a merge needs the Actions CI green on the exact head commit, and nothing reaches main without the
// founder.

const PROJECT_PR = /github\.com\/try-agora-ai\/agora\/pull\//;
const THIS_REPOSITORY = /(^|[/:])agora(\.git)?$/i;
// The newest check run of each, on the head commit. A check run is written only by a GitHub App, never by a user's
// token, so a commit status with the same name stands for nothing. `CI passed` is the job of ci.yml that needs all others.
const REQUIRED_CHECKS = [
  { workflow: "CI", name: "CI passed" },
  { workflow: "Pull request format", name: "Branches, description, tests, dependencies and commits" },
];
const STATUS_CONTEXT = "the Actions CI";
const PRODUCTION = /^(prod|production)$/i;

const MAIN_FIX =
  "Only the founder approves and merges into main (ADR-0016, ADR-0087). Prepare the promotion and ask the founder.";
const STATUS_FIX =
  "Publish with `bun run publish:pr <branch> <description>`, which waits for the Actions CI on the exact commit and merges only when it is green (docs/DEVELOPMENT.md).";
const LITERAL_FIX = `Name the PR with a literal number in a plain \`gh pr merge <number>\`, so its ${STATUS_CONTEXT} status can be checked.`;
const FORGE_BLOCK = {
  reason:
    "writing a commit status or a check run by hand (local-ci, nightly, CI passed) would forge the result the gates trust.",
  fix: "Let the Actions CI, the local CI or the nightly run post them (docs/DEVELOPMENT.md). To read one, use `gh api` with no write.",
};
const FALLBACK_FIX =
  "The local CI stands in for Actions only by the founder's decision, while Actions is down: ask the founder, who runs it (docs/DEVELOPMENT.md).";
const PR_FIELDS = "url,baseRefName,headRefOid,statusCheckRollup";

const FAN_OUT = new Set(["xargs", "parallel"]);
const INLINE_INTERPRETER = /^(node|bun|deno|python[\d.]*|perl|ruby|php)$/;
const INLINE_FLAG = /^(-[a-zA-Z]*[ce]|--eval|-p|--print)$/;
const INLINE_DANGER = [
  /\bgh\b[\s\S]*\bpr\b[\s\S]*\bmerge\b/,
  /pulls\/[^\s'"]+\/merge/,
  /mergePullRequest/,
  /\/statuses\//,
  /\/check-runs/,
  /postStatus/,
  // #973: the receipt ci:local takes in place of a mutation run; only that run, under the CI lock, writes it.
  /mutation-receipts|writeReceipt/,
  // ADR-0114, #1017: only the nightly run writes the baseline; manual seeding belongs to the founder.
  /mutation-baseline|writeBaseline/,
  /publish-pr\.mjs|publish:pr/,
  /\brailway\b[\s\S]*\b(up|deploy|redeploy|down)\b/,
  /\bwrangler\b[\s\S]*\bdeploy\b/,
  /core\.hookspath/i,
];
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
const PR_BASE_VALUES = ["B", "base", "t", "title", "b", "body", "F", "body-file", "H", "head", "R", "repo"];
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

function checkPrMerge(selector, repo, cwd, ctx) {
  const args = ["pr", "view", ...(selector ? [selector] : []), "--json", PR_FIELDS];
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
  const states = REQUIRED_CHECKS.map(({ workflow, name }) => {
    const newest = (pr.statusCheckRollup ?? [])
      .filter((check) => check.__typename === "CheckRun" && check.workflowName === workflow && check.name === name)
      .sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")))[0];
    return { name, state: newest ? newest.conclusion || newest.status || "PENDING" : "no check" };
  });
  if (states.every(({ state }) => state === "SUCCESS")) return null;
  return {
    reason: `the head commit ${pr.headRefOid} has ${states.map(({ name, state }) => `"${name}" = ${state}`).join(", ")} from ${STATUS_CONTEXT}, and a merge needs every one green on that exact commit.`,
    fix: STATUS_FIX,
  };
}

/** The path of an API call: `gh api` also takes a full URL and a query string, and neither changes what it reaches. */
const apiPath = (endpoint) =>
  endpoint
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/[?#].*$/s, "")
    .replace(/^\/+/, "");

function checkGraphql(fields) {
  const query = fields.join("\n");
  if (!/mutation/.test(query)) return null;
  if (/mergePullRequest|enablePullRequestAutoMerge|mergeBranch/.test(query)) {
    return { reason: "a merge through the GraphQL API skips the status check.", fix: STATUS_FIX };
  }
  if (/baseRefName:\s*\\?"main/.test(query)) {
    return { reason: "an agent cannot point a PR at main.", fix: MAIN_FIX };
  }
  return null;
}

function checkGhApi(args, cwd, ctx) {
  const { positional, values, given } = readArgs(args, GH_API_VALUES);
  if (given("help", "h")) return null;
  const endpoint = apiPath(positional[0]?.value ?? "");
  const fields = values("f", "raw-field", "F", "field").map((field) => field.value);
  const hasInput = values("input").length > 0;
  if (endpoint === "graphql") return checkGraphql(fields);
  // gh takes the last -X it is given.
  const method = (values("X", "method").at(-1)?.value ?? (fields.length || hasInput ? "POST" : "GET")).toUpperCase();
  if (method === "GET") return null;
  if (endpoint.startsWith("$")) {
    return {
      reason: "the endpoint of a write to the GitHub API is not literal, so it cannot be checked.",
      fix: LITERAL_FIX,
    };
  }
  if (/\/pulls\/[^/]+\/merge\/?$/.test(endpoint)) {
    const merge = /^repos\/([^/$]+\/[^/$]+)\/pulls\/([^/$]+)\/merge\/?$/.exec(endpoint);
    if (!merge) return { reason: "the PR in this merge is not literal.", fix: LITERAL_FIX };
    return checkPrMerge(merge[2], merge[1].includes("{") ? undefined : merge[1], cwd, ctx);
  }
  if (/\/merges\/?$/.test(endpoint)) {
    return { reason: "a direct merge through the API has no PR and no status to check.", fix: STATUS_FIX };
  }
  if (/\/pulls(\/[^/]+)?\/?$/.test(endpoint) && fields.includes("base=main")) {
    return { reason: "an agent cannot point a PR at main.", fix: MAIN_FIX };
  }
  const ref = /\/git\/refs\/heads\/(main|development)\/?$/.exec(endpoint);
  if (ref) {
    return {
      reason: `writing the ${ref[1]} branch through the API skips every gate.`,
      fix: ref[1] === "main" ? MAIN_FIX : STATUS_FIX,
    };
  }
  // Any write, whatever its fields say: a context in a variable or a file reads the same to this check.
  if (/\/statuses\/|\/check-runs(\/|$)/.test(endpoint)) return FORGE_BLOCK;
  return null;
}

/**
 * ADR-0087: the gate is this project's main; another repository's main follows that repository's own flow. Only a target
 * known to be another repository is exempt, so a variable, a GH_REPO override or an unreadable origin is refused.
 */
function targetsAnotherRepository(command, selector, repos, cwd, ctx) {
  const overrides = [...(command.assignments ?? []), ...command.words.map((word) => word.value)];
  if (overrides.some((value) => /^GH_(REPO|HOST)=/.test(value))) return false;
  // gh lets a PR's URL win over --repo and the directory.
  if (selector?.dynamic) return false;
  if (/^https?:/i.test(selector?.value ?? "")) return isAnotherRepository(selector.value.replace(/\/pull\/.*$/, ""));
  // gh reads an empty --repo as no flag at all.
  const named = repos.filter((repo) => repo.dynamic || repo.value !== "");
  if (named.length > 0) return named.every((repo) => !repo.dynamic && isAnotherRepository(repo.value));
  const origin = ctx.git(["remote", "get-url", "origin"], cwd);
  return origin.status === 0 && isAnotherRepository(origin.stdout.trim());
}

function isAnotherRepository(target) {
  const clean = target.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return clean !== "" && !clean.includes("{}") && !THIS_REPOSITORY.test(clean);
}

export function checkGh(command, cwd, ctx) {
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
    if (rest.some((word) => /statuses/.test(word.value))) return FORGE_BLOCK;
    return null;
  }
  if (group?.value === "api") return checkGhApi(argsAfter(group), cwd, ctx);
  if (group?.value === "workflow" && action?.value === "run") {
    const named = argsAfter(action).some((word) => PRODUCTION.test(word.value.replace(/^.*=/, "")));
    if (!named) return null;
    return {
      reason: "this workflow would run against production.",
      fix: "Name a non-production environment explicitly. Production changes are the founder's (ADR-0087).",
    };
  }
  if (group?.value !== "pr" || !action) return null;
  if (action.value === "create" || action.value === "edit") {
    const { values, given, positional } = readArgs(argsAfter(action), PR_BASE_VALUES);
    if (given("help", "h") || (action.value === "create" && given("dry-run"))) return null;
    if (!values("B", "base").some((word) => word.value === "main")) return null;
    // Only what sits before the subcommand is a global flag: past it, `--body "-Rx"` is the PR's text.
    const globalRepos = readArgs(after.slice(0, after.indexOf(action)), ["R", "repo"]).values("R", "repo");
    const selector = action.value === "edit" ? positional[0] : undefined;
    if (targetsAnotherRepository(command, selector, [...globalRepos, ...values("R", "repo")], cwd, ctx)) return null;
    return { reason: "an agent cannot open or point a PR at main.", fix: MAIN_FIX };
  }
  if (action.value !== "merge") return null;
  const merge = readArgs(argsAfter(action), PR_MERGE_VALUES);
  if (merge.given("help", "h")) return null;
  if (FAN_OUT.has(baseName(words[0].value))) {
    return {
      reason: `${baseName(words[0].value)} supplies the PR at run time, so it cannot be checked.`,
      fix: LITERAL_FIX,
    };
  }
  const selector = merge.positional[0];
  if (selector?.dynamic) return { reason: "the PR in this merge is not literal.", fix: LITERAL_FIX };
  const repo = merge.values("R", "repo")[0] ?? global.values("R", "repo")[0];
  return checkPrMerge(selector?.value, repo?.value, cwd, ctx);
}

const PUBLISH = /^(publish:pr|(.*\/)?publish-pr\.mjs)$/;

/**
 * The promotion runs through this script, which can open what the agent may not: the founder's alone (ADR-0087). The
 * script may sit behind any runner (`timeout`, `hc-project test`, `bash ci-lock.sh`), so any word counts.
 */
export function checkPublish({ words }) {
  if (isTextOnly(baseName(words[0]?.value ?? ""))) return null;
  const at = words.findIndex((word) => PUBLISH.test(word.value));
  if (at === -1) return null;
  // bun and npm drop the `--` and hand the next word over as the first argument.
  const branch = words.slice(at + 1).find((word) => word.value !== "--");
  if (!branch) return null;
  // A word past the branch and the description that is not literal could be the flag.
  const args = words.slice(at + 1).filter((word) => word.value !== "--");
  if (args.some((word, index) => word.value === "--local-ci" || (index > 1 && word.dynamic))) {
    return { reason: "publishing with the local CI in place of Actions is the founder's decision.", fix: FALLBACK_FIX };
  }
  if (branch.dynamic || branch.value.includes("{}")) {
    return {
      reason: "the branch of this publication is not literal, and a promotion is the founder's.",
      fix: "Name the branch literally: bun run publish:pr <branch> <description>.",
    };
  }
  return /^(origin\/)?(development|main)$/.test(branch.value)
    ? { reason: "publishing development is the promotion to main.", fix: MAIN_FIX }
    : null;
}

export function checkHttpClient({ words }) {
  const program = baseName(words[0]?.value ?? "");
  if (!["curl", "wget", "http", "https"].includes(program)) return null;
  const text = words.map((word) => word.value).join(" ");
  // By what the text cites, not by method or flag, which curl spells too many ways (`-sd`, `-sXPOST`, `-d'…'`). An agent
  // has no reason to reach these by hand: a status is read with `gh api`, and a PR with `gh pr view`.
  if (/\/statuses\/|\/check-runs\b/.test(text)) return FORGE_BLOCK;
  if (/\/pulls\/[^/\s]+\/merge\b|\/merges\b|mergePullRequest|enablePullRequestAutoMerge/.test(text)) {
    return { reason: "a merge through a raw HTTP call skips the status check.", fix: STATUS_FIX };
  }
  if (!/github\.com/.test(text)) return null;
  const method = /(?:^|\s)(?:-X\s*|--request[=\s]|--method[=\s])(\w+)/.exec(text)?.[1]?.toUpperCase();
  const sendsBody = /(?:^|\s)(-d|--data\S*|--json|--post-data\S*|--post-file\S*|-F|--form)(\s|=|$)/.test(text);
  if (method ? method === "GET" : !sendsBody) return null;
  if (/\/git\/refs\/heads\/(main|development)\b/.test(text)) {
    return { reason: "writing a protected branch through the API skips every gate.", fix: STATUS_FIX };
  }
  return null;
}

export function checkInlineCode({ words }) {
  if (!INLINE_INTERPRETER.test(baseName(words[0]?.value ?? ""))) return null;
  const flag = words.findIndex((word) => INLINE_FLAG.test(word.value));
  const code = flag === -1 ? undefined : words[flag + 1]?.value;
  if (!code || !INLINE_DANGER.some((danger) => danger.test(code))) return null;
  return {
    reason: "this inline code runs a gated action, which cannot be checked from inside the code.",
    fix: "Run the action as a plain shell command, so the guard can check it.",
  };
}
