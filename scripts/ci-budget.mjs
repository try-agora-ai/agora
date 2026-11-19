// `node scripts/ci-budget.mjs <minutes>` (#1090): the last step of every job of `ci.yml`. It reads the job's steps from
// the Actions API and fails the job when the job, from its start to this step, took longer than its budget (ADR-0015).
// A slow job fails instead of slowing the pull request down unnoticed; the output names the steps that took the time.
import { fileURLToPath } from "node:url";

const seconds = (from, to) => Math.round((to.getTime() - new Date(from).getTime()) / 1000);

/**
 * @param {{ started_at: string, steps: Array<{ name: string, status: string, started_at: string | null, completed_at: string | null }> }} job
 * @param {number} minutes the job's budget
 * @param {Date} now
 */
export function budgetReport(job, minutes, now) {
  const took = seconds(job.started_at, now);
  const ok = took <= minutes * 60;
  const verdict = ok ? "within" : "over";
  const steps = job.steps
    .filter((step) => step.status === "completed" && step.started_at && step.completed_at)
    .map((step) => ({ name: step.name, took: seconds(step.started_at, new Date(step.completed_at)) }))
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

/** Each job of a run has a runner of its own, so the runner's name tells this job from its matrix siblings. */
export function ownJob(jobs, runnerName) {
  const job = jobs.find((candidate) => candidate.runner_name === runnerName);
  if (!job) throw new Error(`no job of this run runs on ${runnerName}`);
  return job;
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
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const minutes = Number(process.argv[2]);
  if (!Number.isInteger(minutes) || minutes <= 0) {
    console.error(`usage: node scripts/ci-budget.mjs <minutes>, got ${process.argv[2]}`);
    process.exit(2);
  }
  const report = budgetReport(ownJob(await runJobs(), process.env.RUNNER_NAME), minutes, new Date());
  console.log(report.lines.join("\n"));
  if (!report.ok) process.exit(1);
}
