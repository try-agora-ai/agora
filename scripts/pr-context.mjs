// Shared by the checks that compare a pull request with its base branch and read its description
// (check-test-protection, check-new-deps, check-commits).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export function git(args, options = {}) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
}

/** Content of `path` at `ref`, or `undefined` when the file does not exist there. */
export function fileAt(ref, path) {
  try {
    return git(["show", `${ref}:${path}`], { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

/**
 * The dependency updaters, which cannot fill the template. A closed list on purpose: a coding agent that opens
 * pull requests through a GitHub App is also a "Bot" account, and the template is the rule written for agents.
 */
const AUTOMATION_ACCOUNTS = ["dependabot[bot]", "renovate[bot]"];

/** Says whether the pull request of the event is exempt from the description and commit checks, and why. */
export function exemptionFor(pullRequest) {
  const login = pullRequest?.user?.login ?? "";
  return AUTOMATION_ACCOUNTS.includes(login) ? `opened by automation (${login})` : undefined;
}

/** Branches that are never the head of ordinary work: every pull request lands on one of them (ADR-0016). */
export const FIXED_BRANCHES = ["development", "main"];
export const DEFAULT_BASE = "origin/development";

/**
 * Where the pull request comes from: the description, the title, and the commits to compare.
 *
 * - In CI, everything comes from the event file (`GITHUB_EVENT_PATH`). The workflow checks out the head
 *   commit of the pull request, not the merge commit GitHub prepares: compared with the merge base, the
 *   merge commit would also carry what other pull requests took to the base branch.
 * - Locally: `<body-file>` is the description saved to a file, and the base is `origin/development`
 *   unless `--base <ref>` says otherwise (`--base origin/main` for a pull request against `main`).
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export function readPrContext(argv, env) {
  const baseFlag = argv.indexOf("--base");
  const baseArg = baseFlag === -1 ? undefined : argv[baseFlag + 1];
  const bodyFile = argv.find((arg, index) => !arg.startsWith("--") && (baseFlag === -1 || index !== baseFlag + 1));

  if (!bodyFile && env.GITHUB_EVENT_PATH) {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const pr = event.pull_request;
    if (!pr) return { skip: "the event is not a pull request" };
    const exemption = exemptionFor(pr);
    if (exemption) return { skip: exemption };
    return {
      body: pr.body ?? "",
      title: pr.title ?? "",
      base: pr.base.sha,
      head: pr.head.sha,
      baseRef: pr.base.ref,
      headRef: pr.head.ref,
      sameRepository: pr.head.repo?.full_name === pr.base.repo?.full_name,
    };
  }

  return {
    body: bodyFile ? readFileSync(bodyFile, "utf8") : "",
    title: undefined,
    base: baseArg ?? DEFAULT_BASE,
    head: "HEAD",
  };
}

/**
 * A promotion is the pull request that takes `development` to `main` (ADR-0016). Everything in it already
 * went through the test protection and the new dependency checks on its way into `development`, so those
 * two checks do not ask for the same justification a second time.
 */
export function isPromotion(context) {
  return context.baseRef === "main" && context.headRef === "development" && context.sameRepository === true;
}

/**
 * The description as the founder reads it on the pull request page: without HTML comments, which GitHub
 * does not render. A comment left open hides everything after it, so it is cut to the end.
 */
export function visibleText(body) {
  return (body ?? "").replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
}

/** Words that say nothing about why: a reason made only of them is not a reason. */
const FILLER = new Set(
  (
    "motivo motivos razão razao justificativa necessário necessario necessária necessaria precisa preciso " +
    "porque pois sim ajuste ajustes mudança mudanca alteração alteracao teste testes pacote dependência dependencia " +
    "nova novo para por com que uma um os as de do da no na foi era ser é todo tbd lorem ipsum reason needed because"
  ).split(" "),
);

/**
 * What is wrong with the reason of a justification line, or `undefined` when it says enough: at least three
 * words other than filler ("ajuste necessário" says nothing). A placeholder copied from the instructions (`<motivo>`) does not count.
 */
export function reasonProblem(reason) {
  const text = (reason ?? "").replace(/<[^>]*>/g, " ");
  const words = (text.toLowerCase().match(/\p{L}{2,}/gu) ?? []).filter((word) => !FILLER.has(word));
  if (words.length >= 3) return undefined;
  return (reason ?? "").trim() === ""
    ? "has no reason after it."
    : `has a reason that says too little ("${reason.trim()}"): write what changed and why, in at least three words that are not filler.`;
}

/** The commit the branch started from: comparing against it ignores what landed on the base since. */
export function mergeBase(base, head = "HEAD") {
  try {
    return git(["merge-base", base, head], { stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error(
      `Cannot find the common ancestor of "${base}" and "${head}". Fetch the base branch with full history ` +
        "(`git fetch origin development`; in CI, `fetch-depth: 0`) or pass `--base <ref>`.",
    );
  }
}

/** Added and deleted lines since the branch diverged, using NUL delimiters for arbitrary file names. */
export function changedLineCount(context) {
  const base = mergeBase(context.base, context.head);
  const installed = new Set(
    [base, context.head].flatMap((ref) =>
      Object.keys(JSON.parse(fileAt(ref, "skills-lock.json") ?? "{}").skills ?? {}),
    ),
  );
  const generated = (path) =>
    ["bun.lock", "skills-lock.json"].includes(path) ||
    path.startsWith("packages/domain/migrations/meta/") ||
    path.startsWith("apps/web/src/components/ui/") ||
    /\.(png|jpe?g|gif|webp|svg|ico|avif)$/i.test(path) ||
    (path.startsWith(".agents/skills/") && installed.has(path.split("/")[2]));
  const numstat = git(["diff", "--numstat", "-z", "--no-renames", base, context.head]);
  return numstat.split("\0").reduce((total, entry) => {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(entry);
    if (!match || generated(match[3])) return total;
    const [, added, deleted] = match;
    return total + (Number(added) || 0) + (Number(deleted) || 0);
  }, 0);
}
