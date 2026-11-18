// `node scripts/ci-nightly-status.mjs` (#1086): the last job of `ci.yml` outside pull requests. The whole suite ran on
// the commit, so its verdict becomes the commit status `nightly`, which a promotion to main is checked against
// (ADR-0087), and the issue that tells `publish:pr` the base is red is opened or closed by it.
import { execFileSync } from "node:child_process";
import { closeIssue, NIGHTLY_CONTEXT, NIGHTLY_ISSUE, openOrUpdateIssue } from "./ci-local.mjs";

const STATUS_DESCRIPTION_LIMIT = 140;

/**
 * Green only when every job passed. A job skipped or cancelled did not run its part of the suite, and a status green by
 * omission is the lie the gate exists to refuse.
 *
 * @param {Record<string, { result: string }>} needs the `needs` context of the workflow, as JSON
 */
export function verdict(needs) {
  const names = Object.keys(needs);
  const failed = names.filter((name) => needs[name].result !== "success");
  if (names.length === 0) return { state: "failure", description: "no job ran", failed: [] };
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
  const { NEEDS, GITHUB_SHA: sha, GITHUB_REF: ref, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
  reportNightly({
    sha,
    verdict: verdict(JSON.parse(NEEDS)),
    runUrl: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    isDevelopmentHead: () =>
      ref === "refs/heads/development" &&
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
