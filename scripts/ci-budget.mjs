// Time budgets of the merge gate's jobs (#1090, ADR-0015). A slow job fails instead of slowing the pull request down
// unnoticed.
// - `node scripts/ci-budget.mjs <minutes>`, the last step of each job, named "Time budget (<minutes> min)": reads the
//   job's steps from the Actions API and fails the job when, from its start to this step, it took longer than its
//   budget. The output names the steps that took the time.
// - `node scripts/ci-budget.mjs --run`, the workflow's last job: what a job runs after its last step (the actions'
//   cleanup, cache saves, the service containers' teardown) is out of that step's reach, so this job reads every
//   finished job's whole duration and fails the run when one of them took longer than the budget its step names.
// A job the API does not list in time, or jobs it does not return, are not measured: a warning, never a failure (#1362).
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const millis = (from, to) => new Date(to).getTime() - new Date(from).getTime();
const seconds = (from, to) => Math.round(millis(from, to) / 1000);
const BUDGET_STEP = /^Time budget \((\d+) min\)$/;

/**
 * @param {{ started_at: string, steps: Array<{ name: string, status: string, started_at: string | null, completed_at: string | null }> }} job
 * @param {number} minutes the job's budget
 * @param {Date} now
 */
export function budgetReport(job, minutes, now) {
  const took = seconds(job.started_at, now);
  const ok = millis(job.started_at, now) <= minutes * 60_000;
  const verdict = ok ? "within" : "over";
  const steps = job.steps
    .filter((step) => step.status === "completed" && step.started_at && step.completed_at)
    .map((step) => ({ name: step.name, took: seconds(step.started_at, step.completed_at) }))
    .sort((a, b) => b.took - a.took)
    .slice(0, 5);
  return {
    ok,
    seconds: took,
    lines: [
      `The job took ${took} s, ${verdict} its budget of ${minutes * 60} s (${minutes} min).`,
      ...steps.map((step) => `${String(step.took).padStart(5)} s  ${step.name}`),
    ],
  };
}

/**
 * @param {Array<{ name: string, status: string, started_at: string | null, completed_at?: string | null, steps: Array<{ name: string }> }>} jobs
 *   the jobs of the run; only the finished ones with a budget step are measured
 */
export function runReport(jobs) {
  const measured = jobs.flatMap((job) => {
    const minutes = job.steps.map((step) => step.name.match(BUDGET_STEP)?.[1]).find(Boolean);
    if (job.status !== "completed" || !job.started_at || !job.completed_at || !minutes) return [];
    const ok = millis(job.started_at, job.completed_at) <= Number(minutes) * 60_000;
    const took = seconds(job.started_at, job.completed_at);
    return [
      {
        ok,
        line: `${(ok ? "within" : "over").padEnd(6)} ${String(took).padStart(4)} s of ${Number(minutes) * 60} s  ${job.name}`,
      },
    ];
  });
  return { ok: measured.every((job) => job.ok), lines: measured.map((job) => job.line) };
}

/** Each job of a run has a runner of its own, so the runner's name tells this job from its matrix siblings. */
export function ownJob(jobs, runnerName) {
  return jobs.find((candidate) => candidate.runner_name === runnerName);
}

/** How long the step waits for the API to list its own job, reads included: well inside a static job's minute. */
export const OWN_JOB_WAIT_MS = 20_000;

/**
 * The API may not list a job that has just started yet (#1193: the Plan job failed in 9 s with no test run, and its
 * rerun passed), so the step reads the jobs again for a short while before giving up. The deadline covers the reads
 * too, a slow answer included: the wait counts toward the job's own time.
 * @param {(signal: AbortSignal) => Promise<Array<{ runner_name?: string | null }>>} readJobs aborted at the deadline
 * @param {string} runnerName
 * @param {{ timeoutMs?: number, pauseMs?: number }} [options]
 */
export async function waitForOwnJob(readJobs, runnerName, { timeoutMs = OWN_JOB_WAIT_MS, pauseMs = 2_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let reads = 0;
  for (let left = timeoutMs; left > 0; left = deadline - Date.now()) {
    const signal = AbortSignal.timeout(left);
    reads++;
    let jobs;
    try {
      jobs = await untilAborted(readJobs(signal), signal);
    } catch (error) {
      if (signal.aborted) break;
      throw error;
    }
    const job = ownJob(jobs, runnerName);
    if (job) return job;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(pauseMs, deadline - Date.now()))));
  }
  throw new Error(
    `the Actions API did not list this job (runner ${runnerName}) within ${timeoutMs / 1000} s (${reads} reads), ` +
      "so its time was not measured; this is the API, not the budget",
  );
}

/** Settles when the read does or when the signal aborts, whichever comes first, so a read that ignores it still ends. */
function untilAborted(promise, signal) {
  return Promise.race([
    promise,
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  ]);
}

async function runJobs(signal) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN } = process.env;
  const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
  const jobs = [];
  for (let page = 1; ; page++) {
    const response = await fetch(`${url}&page=${page}`, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${GITHUB_TOKEN}` },
      signal,
    });
    if (!response.ok) throw new Error(`the jobs of the run are unreadable: ${response.status} ${response.statusText}`);
    const body = await response.json();
    jobs.push(...body.jobs);
    if (jobs.length >= body.total_count || body.jobs.length === 0) return jobs;
  }
}

/**
 * #1362: an API that does not answer in time is not the job being slow. Failing here turned the run red and, in the
 * Plan job, skipped every test job, so a failed measure only warns, in the log and in the job's summary; the budget
 * fails a job only once it measured it.
 */
function unmeasured(what, reason, { log, summary }) {
  log(`::warning title=Time budget not measured::${reason}`);
  summary(`> [!WARNING]\n> ${what}: ${reason}.\n`);
}

/**
 * The script's entry point, with the API, the clock and the output passed in so the tests drive it.
 * @param {string[]} args
 * @param {{ readJobs: typeof runJobs, runnerName: string, now: () => Date, log: (line: string) => void,
 *   summary: (text: string) => void, wait?: { timeoutMs?: number, pauseMs?: number } }} io
 * @returns {Promise<number>} the exit code
 */
export async function main(args, { readJobs, runnerName, now, log, summary, wait }) {
  if (args[0] === "--run") {
    // The same wait as a job's own step, well inside this job's one-minute timeout, so a read that hangs warns.
    const timeoutMs = wait?.timeoutMs ?? OWN_JOB_WAIT_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    let jobs;
    try {
      jobs = await untilAborted(readJobs(signal), signal);
    } catch (error) {
      const reason = signal.aborted
        ? `the Actions API did not return the jobs of the run within ${timeoutMs / 1000} s`
        : error.message;
      unmeasured("The time budgets were not measured", reason, { log, summary });
      return 0;
    }
    const report = runReport(jobs);
    log(report.lines.join("\n"));
    if (report.ok) return 0;
    log("A job took longer than its budget, counting what ran after its Time budget step.");
    return 1;
  }
  const minutes = Number(args[0]);
  if (!Number.isInteger(minutes) || minutes <= 0) {
    log(`usage: node scripts/ci-budget.mjs <minutes>, got ${args[0]}`);
    return 2;
  }
  let own;
  try {
    own = await waitForOwnJob(readJobs, runnerName, wait);
  } catch (error) {
    unmeasured("The time budget was not measured", error.message, { log, summary });
    return 0;
  }
  const report = budgetReport(own, minutes, now());
  log(report.lines.join("\n"));
  return report.ok ? 0 : 1;
}

// Not `import.meta.main`: the Rust and image jobs run the runner's own Node, which may predate it.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), {
    readJobs: runJobs,
    runnerName: process.env.RUNNER_NAME,
    now: () => new Date(),
    log: (line) => console.log(line),
    summary: (text) => {
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    },
  });
}
