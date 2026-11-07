// The nightly run (#818, ADR-0087): the whole suite and the journeys on `development`, which catch what the selection
// of `ci:local` let through and what breaks between pull requests. It runs on infrastructure of its own: the shared one
// may be down after a reboot, and it must not load what the authors are using.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import {
  closeIssue,
  e2eSettler,
  NIGHTLY_CONTEXT,
  NIGHTLY_ISSUE,
  openOrUpdateIssue,
  postStatus,
  prepareCheckout,
  requireLock,
  runPipeline,
  sh,
  stateDir,
  waitForQuiet,
} from "./ci-local.mjs";
import { fullPlan } from "./ci-plan.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const TAIL_LINES = 60;

/** Keeps the issue readable: the end of each failed step, without terminal colors. */
export function issueBody({ sha, failed, lines, tail, logPath }) {
  const end = stripVTControlCharacters(tail).split("\n").slice(-TAIL_LINES).join("\n").replaceAll("```", "'''");
  return [
    `A rodada noturna falhou em \`${sha}\`, no passo **${failed.join(", ")}**.`,
    `Passos:\n\n\`\`\`\n${lines.join("\n")}\n\`\`\``,
    `Fim da saída (completa em \`${logPath}\`, na máquina da rodada):\n\n\`\`\`\n${end}\n\`\`\``,
  ].join("\n\n");
}

/**
 * The whole suite, then the memory evals (#985): real model calls, so only here, never in a pull request's run. Last,
 * so the suite's steps never wait for the model; a canary that leaks makes the step and the night red, which blocks
 * the promotion (ADR-0087).
 */
export const nightlyPlan = (root) => [
  ...fullPlan(root),
  { name: "evals:memory", command: ["bun", "run", "evals:memory"] },
];

/** @returns {Promise<boolean>} whether the run was green */
export async function runNightly({ sha, plan, prepare, settler, report, resolve, status, log }) {
  const logPath = join(stateDir(), "nightly.log");
  status(sha, "pending", "running locally");
  const checkout = await prepare({ sha, ownInfra: true, logPath });
  try {
    const { failed, lines, tail } = await runPipeline(plan(), {
      exec: checkout.exec,
      quiet: waitForQuiet,
      keepGoing: true,
      settleE2e: settler({ checkout, label: `nightly-${new Date().toISOString().slice(0, 10)}` }),
    });
    log(`${lines.join("\n")}\n${failed.length === 0 ? "NIGHTLY_OK" : "NIGHTLY_FAIL"} ${sha}`);
    if (failed.length > 0) report(NIGHTLY_ISSUE, issueBody({ sha, failed, lines, tail, logPath }));
    status(
      sha,
      failed.length === 0 ? "success" : "failure",
      failed.length === 0 ? "whole suite passed" : `failed: ${failed.join(", ")}`,
    );
    if (failed.length === 0) resolve(NIGHTLY_ISSUE, `A rodada noturna passou em \`${sha}\`.`);
    return failed.length === 0;
  } finally {
    await checkout.close();
  }
}

if (import.meta.main) {
  requireLock();
  const ref = process.env.AGORA_CI_NIGHTLY_REF ?? "origin/development";
  // A try on another ref proves nothing about development, and may not be on GitHub at all.
  const status = process.env.AGORA_CI_NIGHTLY_REF
    ? () => undefined
    : (commit, state, description) => {
        // GitHub being away must not cost the night its run: without the status, a promotion is refused anyway.
        try {
          postStatus(NIGHTLY_CONTEXT, commit, state, description);
        } catch (error) {
          console.error(`could not post the nightly status: ${error.message}`);
        }
      };
  const sha = sh("git", ["rev-parse", ref], { cwd: repoRoot });
  const history = join(stateDir(), "nightly-history.txt");
  mkdirSync(stateDir(), { recursive: true });
  const started = new Date().toISOString();
  let green = false;
  try {
    green = await runNightly({
      sha,
      plan: () => nightlyPlan(repoRoot),
      prepare: prepareCheckout,
      settler: e2eSettler,
      report: openOrUpdateIssue,
      resolve: closeIssue,
      status,
      log: console.log,
    });
  } catch (error) {
    // The machine could not run the suite. That is not the code's fault, but a silent night hides it just the same.
    status(sha, "error", `could not run: ${error.message}`);
    openOrUpdateIssue(NIGHTLY_ISSUE, `A rodada noturna não conseguiu rodar em \`${sha}\`: ${error.message}`);
    throw error;
  } finally {
    appendFileSync(history, `${started}\t${new Date().toISOString()}\t${sha}\t${green ? "green" : "red"}\n`);
  }
  process.exitCode = green ? 0 : 1;
}
