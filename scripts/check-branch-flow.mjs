// Checks where a pull request comes from and where it goes (ADR-0016):
//
// - work leaves `development` on a short branch and comes back to `development`;
// - `main` only receives `development` (a promotion) or a `hotfix/*` branch;
// - `main` is never merged back into `development`.
//
// Usage:
//   node scripts/check-branch-flow.mjs [--base <ref>]   # locally: the head is the current branch
//   node scripts/check-branch-flow.mjs                  # in CI: reads GITHUB_EVENT_PATH
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_BASE, FIXED_BRANCHES, git } from "./pr-context.mjs";

/**
 * @param {{ baseRef: string, headRef: string, sameRepository?: boolean }} pullRequest branch names, without `origin/`
 * @returns {string | undefined} what is wrong with the route of the pull request, and what to do
 */
export function branchFlowProblem({ baseRef, headRef, sameRepository = true }) {
  const changeBase =
    'Open it against "development": on the pull request page, click Edit next to the title and change the base branch.';
  if (!FIXED_BRANCHES.includes(baseRef)) {
    return (
      `Pull requests land on "development" (or on "main", for a promotion or a hotfix); this one targets ` +
      `"${baseRef}". ${changeBase}`
    );
  }
  if (baseRef === "main") {
    if (headRef === "development" && sameRepository) return undefined;
    if (headRef.startsWith("hotfix/") && headRef.length > "hotfix/".length) return undefined;
    return (
      `"main" only receives "development" (a promotion) or a "hotfix/*" branch; this pull request comes from ` +
      `"${headRef}". ${changeBase}`
    );
  }
  if (headRef === "main" && sameRepository) {
    return (
      '"main" is never merged back into "development": main only receives. Bring the change on a short branch ' +
      'created from "development" (git switch -c fix/<issue>-<slug> origin/development) and open the pull request from it.'
    );
  }
  if (FIXED_BRANCHES.includes(headRef) && sameRepository) {
    return `A pull request cannot go from "${headRef}" to "${baseRef}". Work on a short branch created from "development".`;
  }
  return undefined;
}

function readPullRequest(argv, env) {
  const baseFlag = argv.indexOf("--base");
  if (baseFlag === -1 && env.GITHUB_EVENT_PATH) {
    const pr = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).pull_request;
    if (!pr) return undefined;
    return {
      baseRef: pr.base.ref,
      headRef: pr.head.ref,
      sameRepository: pr.head.repo?.full_name === pr.base.repo?.full_name,
    };
  }
  const base = baseFlag === -1 ? DEFAULT_BASE : (argv[baseFlag + 1] ?? DEFAULT_BASE);
  return {
    baseRef: base.replace(/^origin\//, ""),
    headRef: git(["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
  };
}

function main(argv) {
  const pullRequest = readPullRequest(argv, process.env);
  if (!pullRequest) {
    console.log("check:branch-flow: skipped, the event is not a pull request");
    return 0;
  }
  const problem = branchFlowProblem(pullRequest);
  if (problem) {
    console.error(problem);
    return 1;
  }
  console.log(`check:branch-flow: "${pullRequest.headRef}" into "${pullRequest.baseRef}" follows the branch model`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
