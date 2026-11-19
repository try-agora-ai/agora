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
  const { RUN_ID, RUN_URL, HEAD_SHA: sha, HEAD_BRANCH, GITHUB_REPOSITORY } = process.env;
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  // filter=latest: after a re-run, each job's newest attempt, the ones carried over from earlier attempts included.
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
  reportNightly({
    sha,
    verdict: verdict(jobs),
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
