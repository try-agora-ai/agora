// ADR-0087, #1148: the merge gate for development is the Actions CI, read the same way by `publish:pr` and the guard.
// It reads workflow runs, not commit statuses or check runs by name: a run is written only by GitHub, carries the file of
// its workflow, its event, its commit and its pull request, and concludes `success` only when every job passed.

/** The workflows whose newest run on the exact commit of the pull request must be green. */
const GATE_WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/pr-format.yml"];
export const FORMAT_WORKFLOW = ".github/workflows/pr-format.yml";

/** The API path that lists the runs of a commit, for `gh api`; `repo` is `owner/name` or `{owner}/{repo}`. */
export const runsEndpoint = (repo, sha) => `repos/${repo}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`;
export const RUNS_JQ =
  "[.workflow_runs[]|{id,path,head_sha,event,status,conclusion,html_url,pull_requests:[.pull_requests[].number]}]";

/**
 * The newest run of each gate workflow that belongs to this pull request and this commit, whatever else the API returns.
 * `formatAfter`: a pull request format run must be newer than this id, because the description changed after it ran.
 * @param {Array<{ id: number, path: string, head_sha: string, event?: string, status: string, conclusion: string | null,
 *   html_url: string, pull_requests?: number[] }>} runs
 * @param {{ sha: string, pr: string | number, formatAfter?: number }} target
 * @returns {{ state: "green" | "red" | "pending", runs: Array<object | undefined>, reason: string }}
 */
export function judgeRuns(runs, { sha, pr, formatAfter = 0 }) {
  const newest = GATE_WORKFLOWS.map(
    (path) =>
      runs
        .filter(
          (run) =>
            run.path === path &&
            run.head_sha === sha &&
            (run.event ?? "pull_request") === "pull_request" &&
            (run.pull_requests ?? []).map(Number).includes(Number(pr)) &&
            (path !== FORMAT_WORKFLOW || run.id > formatAfter),
        )
        .sort((a, b) => b.id - a.id)[0],
  );
  const bad = newest.find((run) => run?.status === "completed" && run.conclusion !== "success");
  if (bad) {
    return {
      state: "red",
      runs: newest,
      reason: `${bad.path} run ${bad.id} on ${sha} ended ${bad.conclusion}: ${bad.html_url}`,
    };
  }
  if (newest.every((run) => run?.status === "completed")) return { state: "green", runs: newest, reason: "" };
  const waiting = GATE_WORKFLOWS.map((path, at) => {
    const run = newest[at];
    return run ? `${path} run ${run.id} on ${sha} is ${run.status}` : `${path} has no run of #${pr} on ${sha}`;
  }).filter((_, at) => newest[at]?.status !== "completed");
  return { state: "pending", runs: newest, reason: waiting.join("; ") };
}
