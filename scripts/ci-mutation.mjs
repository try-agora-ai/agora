// `node scripts/ci-mutation.mjs` (#1086): the daily mutation of ADR-0114, in `.github/workflows/mutation.yml`. It
// mutates what entered development since the mutation baseline, which the workflow keeps in the Actions cache, and
// reports the survivors to their own issue. The baseline rules are the night's (scripts/ci-nightly.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closeIssue, openOrUpdateIssue } from "./ci-local.mjs";
import { MUTATION_ISSUE, mutationStart, reportMutation } from "./ci-nightly.mjs";
import { nextBaseline, readBaseline, reportPath, writeBaseline } from "./mutation-nightly.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

/** @returns {Promise<boolean>} whether the day mutated clean */
export async function runDailyMutation({
  sha,
  runUrl,
  baseline,
  mutate,
  readReport,
  writeBaseline,
  report,
  resolve,
  log,
}) {
  const { since, seed } = mutationStart({ baseline, sha, tryRef: false });
  if (seed) writeBaseline(seed);
  const code = await mutate(since);
  let mutation;
  try {
    mutation = readReport();
  } catch (error) {
    log(`could not read the mutation report: ${error.message}`);
  }
  // A report of another commit is an old one, and a clean report with a red exit, or a red one with a crash, contradicts
  // its process: neither proves anything.
  const red = mutation && (mutation.survivors.length > 0 || mutation.unproven.length > 0);
  if (mutation?.head !== sha || code !== (red ? 1 : 0)) mutation = undefined;
  if (mutation) writeBaseline(nextBaseline(baseline ?? seed, mutation));
  try {
    if (mutation) reportMutation({ sha, mutation, report, resolve });
    else {
      report(
        MUTATION_ISSUE,
        `A mutação diária desde \`${since}\` não terminou em \`${sha}\` (exit ${code}) e não deixou um relatório que bata com o resultado do processo: nada foi provado neste dia (ADR-0114). Execução: ${runUrl}`,
      );
    }
  } catch (error) {
    log(`could not update the issue: ${error.message}`);
  }
  return code === 0 && mutation !== undefined;
}

/**
 * #1139: the run worker's and the Connectors' tests run only the prepared Temporal binaries, and Stryker runs their
 * tests without the packages' `test` scripts that prepare them. A preparation that fails is the day's exit: a red day
 * with no report, which the survivors issue hears about and which leaves the baseline where it was.
 * @param {string} since
 * @param {(command: string, args: string[]) => number | null} run a process's exit code, null when it was killed
 */
export function prepareAndMutate(since, run) {
  const prepared = run("bun", ["run", "temporal:prepare"]);
  if (prepared !== 0) return prepared ?? 2;
  return run("node", ["scripts/mutation-nightly.mjs", since]) ?? 2;
}

if (import.meta.main) {
  const { GITHUB_SHA: sha, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const green = await runDailyMutation({
    sha,
    runUrl: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    baseline: readBaseline(),
    mutate: async (since) =>
      prepareAndMutate(since, (command, args) => spawnSync(command, args, { cwd: repoRoot, stdio: "inherit" }).status),
    readReport: () => (existsSync(reportPath()) ? JSON.parse(readFileSync(reportPath(), "utf8")) : undefined),
    writeBaseline: (each) => writeBaseline(each),
    report: openOrUpdateIssue,
    resolve: closeIssue,
    log: console.error,
  });
  process.exitCode = green ? 0 : 1;
}
