// Time budgets of the merge gate's jobs (#1090, ADR-0015). A slow job fails instead of slowing the pull request down
// unnoticed.
// - `node scripts/ci-budget.mjs <minutes>`, the last step of each job, named "Time budget (<minutes> min)": reads the
//   job's steps from the Actions API and fails the job when, from its start to this step, it took longer than its
//   budget. The output names the steps that took the time.
// - `node scripts/ci-budget.mjs --run`, the workflow's last job: what a job runs after its last step (the actions'
//   cleanup, cache saves, the service containers' teardown) is out of that step's reach, so this job reads every
//   finished job's whole duration and fails the run when one of them took longer than the budget its step names.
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

/**
 * The API may not list a job that has just started yet (#1193: the Plan job failed in 9 s with no test run, and its
 * rerun passed), so the step reads the jobs again for a short while before giving up. The wait counts toward the job's
 * own time, so it stays well inside the smallest budget, a static job's minute.
 * @param {() => Promise<Array<{ runner_name?: string | null }>>} readJobs
 * @param {string} runnerName
 * @param {{ reads?: number, pauseMs?: number, sleep?: (ms: number) => Promise<void> }} [options]
 */
export async function waitForOwnJob(readJobs, runnerName, options = {}) {
  const { reads = 10, pauseMs = 2_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = options;
  for (let read = 1; read <= reads; read++) {
    const job = ownJob(await readJobs(), runnerName);
    if (job) return job;
    if (read < reads) await sleep(pauseMs);
  }
  throw new Error(
    `the Actions API did not list this job (runner ${runnerName}) after ${reads} reads over ${((reads - 1) * pauseMs) / 1000} s, ` +
      "so its time was not measured; this is the API, not the budget",
  );
}

async function runJobs() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN } = process.env;
  const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
  const jobs = [];
  for (let page = 1; ; page++) {
    const response = await fetch(`${url}&page=${page}`, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${GITHUB_TOKEN}` },
    });
    if (!response.ok) throw new Error(`the jobs of the run are unreadable: ${response.status} ${response.statusText}`);
    const body = await response.json();
    jobs.push(...body.jobs);
    if (jobs.length >= body.total_count || body.jobs.length === 0) return jobs;
  }
}

// Not `import.meta.main`: the Rust and image jobs run the runner's own Node, which may predate it.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--run") {
  const report = runReport(await runJobs());
  console.log(report.lines.join("\n"));
  if (!report.ok) {
    console.error("A job took longer than its budget, counting what ran after its Time budget step.");
    process.exit(1);
  }
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const minutes = Number(process.argv[2]);
  if (!Number.isInteger(minutes) || minutes <= 0) {
    console.error(`usage: node scripts/ci-budget.mjs <minutes>, got ${process.argv[2]}`);
    process.exit(2);
  }
  const own = await waitForOwnJob(runJobs, process.env.RUNNER_NAME).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
  const report = budgetReport(own, minutes, new Date());
  console.log(report.lines.join("\n"));
  if (!report.ok) process.exit(1);
}
