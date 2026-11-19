// `node scripts/ci-nightly-status.mjs` (#1086): `.github/workflows/nightly-status.yml`, once a run of `ci.yml` outside
// pull requests has completed. The whole suite ran on the commit, so its verdict becomes the commit status `nightly`,
// which a promotion to main is checked against (ADR-0087), and the issue that tells `publish:pr` the base is red is
// opened or closed by it. It reads the finished run from outside: a job of the run itself would report before its own
// cleanup and its own time budget (#1090) were settled.
import { execFileSync } from "node:child_process";
import { closeIssue, NIGHTLY_CONTEXT, NIGHTLY_ISSUE, openOrUpdateIssue } from "./ci-local.mjs";

const STATUS_DESCRIPTION_LIMIT = 140;

/**
 * Green only when every job of the run passed, the Time budgets job included. A job skipped or cancelled did not run its
 * part of the suite, and a status green by omission is the lie the gate exists to refuse.
 *
 * @param {Array<{ name: string, conclusion: string | null }>} jobs the jobs of the run's latest attempt
 */
export function verdict(jobs) {
  const failed = jobs.filter((job) => job.conclusion !== "success").map((job) => job.name);
  if (jobs.length === 0) return { state: "failure", description: "no job ran", failed: [] };
  if (failed.length === 0) return { state: "success", description: "whole suite passed", failed };
  return { state: "failure", description: `failed: ${failed.join(", ")}`, failed };
}

/** The last job of `ci.yml`: a run whose jobs do not include it did not reach its end. */
export const LAST_JOB = "Time budgets";

/**
 * The verdict of the attempt that completed, or why there is none to publish. A rerun started after the event makes
 * that attempt stale: the newer one completes and publishes for itself. The event's own conclusion counts too: a jobs
 * list read while the Actions API still builds it must not turn a red run green.
 *
 * @param {{ attempt: number, conclusion: string }} event the `workflow_run` that completed
 * @param {Array<{ run_attempt: number, status: string }>} reads the run as read before and after its jobs
 * @param {Array<{ name: string, conclusion: string | null }>} jobs
 */
export function judgeRun(event, reads, jobs) {
  const stale = reads.find((run) => run.run_attempt !== event.attempt || run.status !== "completed");
  if (stale) {
    return {
      skip: `attempt ${event.attempt} is no longer the run's last completed one (attempt ${stale.run_attempt} is ${stale.status}): it publishes for itself`,
    };
  }
  const judged = verdict(jobs);
  const missing = jobs.some((job) => job.name === LAST_JOB) ? [] : [`${LAST_JOB} (did not run)`];
  const run = event.conclusion === "success" ? [] : [`the run (${event.conclusion})`];
  const failed = [...judged.failed, ...missing, ...run];
  if (failed.length === 0) return judged;
  return { state: "failure", description: `failed: ${failed.join(", ")}`, failed };
}

/** The status first: GitHub's issues being away must not change the commit's result. */
export function reportNightly({ sha, verdict, runUrl, isDevelopmentHead, status, report, resolve, log }) {
  status(sha, verdict.state, verdict.description, runUrl);
  try {
    // Runs on development finish out of order; only the newest commit speaks for the base.
    if (!isDevelopmentHead()) return;
    if (verdict.state === "success") resolve(NIGHTLY_ISSUE, `A suíte inteira passou em \`${sha}\`: ${runUrl}`);
    else {
      const failed = verdict.failed.length > 0 ? verdict.failed.join(", ") : "nenhum job rodou";
      report(
        NIGHTLY_ISSUE,
        `A suíte inteira falhou em \`${sha}\`, no job **${failed}**. Execução, com a saída de cada job: ${runUrl}`,
      );
    }
  } catch (error) {
    log(`could not update the issue: ${error.message}`);
  }
}

if (import.meta.main) {
  const { RUN_ID, RUN_ATTEMPT, RUN_CONCLUSION, RUN_URL, HEAD_SHA: sha, HEAD_BRANCH, GITHUB_REPOSITORY } = process.env;
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  const readRun = () =>
    JSON.parse(
      gh(["api", `repos/${GITHUB_REPOSITORY}/actions/runs/${RUN_ID}`, "--jq", "{run_attempt, status} | @json"]),
    );
  const before = readRun();
  // filter=latest: each job's newest attempt, the ones a partial rerun carried over included; the reads around it
  // prove that newest attempt is the completed one of the event.
  const jobs = gh([
    "api",
    "--paginate",
    `repos/${GITHUB_REPOSITORY}/actions/runs/${RUN_ID}/jobs?filter=latest&per_page=100`,
    "--jq",
    // One compact JSON per line: a page's output follows another's with no separator.
    ".jobs[] | {name, conclusion} | @json",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const judged = judgeRun({ attempt: Number(RUN_ATTEMPT), conclusion: RUN_CONCLUSION }, [before, readRun()], jobs);
  if (judged.skip) {
    console.log(judged.skip);
    process.exit(0);
  }
  reportNightly({
    sha,
    verdict: judged,
    runUrl: RUN_URL,
    isDevelopmentHead: () =>
      HEAD_BRANCH === "development" &&
      gh(["api", `repos/${GITHUB_REPOSITORY}/commits/development`, "--jq", ".sha"]) === sha,
    status: (commit, state, description, url) =>
      gh([
        "api",
        `repos/${GITHUB_REPOSITORY}/statuses/${commit}`,
        "-f",
        `state=${state}`,
        "-f",
        `context=${NIGHTLY_CONTEXT}`,
        "-f",
        `description=${description.slice(0, STATUS_DESCRIPTION_LIMIT)}`,
        "-f",
        `target_url=${url}`,
      ]),
    report: openOrUpdateIssue,
    resolve: closeIssue,
    log: console.error,
  });
}
