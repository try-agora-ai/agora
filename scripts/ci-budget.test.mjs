import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { budgetReport, OWN_JOB_WAIT_MS, ownJob, runReport, waitForOwnJob } from "./ci-budget.mjs";

const step = (name, started, completed) => ({
  name,
  status: "completed",
  started_at: `2026-11-18T10:${started}Z`,
  completed_at: `2026-11-18T10:${completed}Z`,
});

const job = {
  runner_name: "blacksmith-4vcpu-ubuntu-2404-abc",
  status: "in_progress",
  started_at: "2026-11-18T10:00:00Z",
  steps: [
    step("Set up job", "00:00", "00:04"),
    step("Run bun install --frozen-lockfile", "00:04", "00:07"),
    step("test packages/domain", "00:07", "02:20"),
    { name: "Time budget", status: "in_progress", started_at: "2026-11-18T10:02:20Z", completed_at: null },
  ],
};

// fails if: a job past its budget passes, or the measure stops at the last step instead of the whole job so far
test("a job past its budget fails and names its slowest steps", () => {
  const report = budgetReport(job, 2, new Date("2026-11-18T10:02:21Z"));
  assert.equal(report.ok, false);
  assert.equal(report.seconds, 141);
  assert.deepEqual(report.lines, [
    "The job took 141 s, over its budget of 120 s (2 min).",
    "  133 s  test packages/domain",
    "    4 s  Set up job",
    "    3 s  Run bun install --frozen-lockfile",
  ]);
});

// fails if: a job within its budget fails, or the step still running counts as a step that took no time
test("a job within its budget passes", () => {
  const report = budgetReport(job, 3, new Date("2026-11-18T10:02:21Z"));
  assert.equal(report.ok, true);
  assert.equal(report.lines[0], "The job took 141 s, within its budget of 180 s (3 min).");
  assert.equal(report.lines.length, 4);
});

// fails if: the comparison rounds the duration, so a job up to half a second past its budget passes
test("the budget holds to the millisecond", () => {
  const empty = { started_at: "2026-11-18T10:00:00Z", steps: [] };
  assert.equal(budgetReport(empty, 1, new Date("2026-11-18T10:01:00.000Z")).ok, true);
  assert.equal(budgetReport(empty, 1, new Date("2026-11-18T10:01:00.001Z")).ok, false);
});

const finished = (name, minutes, started, completed) => ({
  name,
  status: "completed",
  started_at: `2026-11-18T10:${started}Z`,
  completed_at: `2026-11-18T10:${completed}Z`,
  steps: [step(`Time budget (${minutes} min)`, "00:10", "00:11"), step("Post Run actions/checkout", "00:11", "00:12")],
});

// fails if: a job passes on the steps before its budget step while the cleanup and cache saves after it push the whole
// job past its budget, or a job without a budget step (the referee itself, a skipped job) is held to one
test("the run fails when a whole job, with what ran after its budget step, took longer than its budget", () => {
  const rust = finished("Rust (fmt, clippy and tests)", 3, "00:00", "03:05");
  const lint = finished("static", 1, "00:00", "00:40");
  const referee = { name: "Time budgets", status: "in_progress", started_at: "2026-11-18T10:03:06Z", steps: [] };
  const skipped = { name: "End-to-end journeys", status: "completed", started_at: null, completed_at: null, steps: [] };
  assert.deepEqual(runReport([rust, lint, referee, skipped]), {
    ok: false,
    lines: ["over    185 s of 180 s  Rust (fmt, clippy and tests)", "within   40 s of 60 s  static"],
  });
  assert.equal(runReport([lint, referee]).ok, true);
});

// fails if: the step reads the duration of another job of the run, one of the matrix's siblings
test("the job is the one that runs on this runner", () => {
  const other = { ...job, runner_name: "blacksmith-4vcpu-ubuntu-2404-xyz" };
  assert.equal(ownJob([other, job], "blacksmith-4vcpu-ubuntu-2404-abc"), job);
  assert.equal(ownJob([other], "blacksmith-4vcpu-ubuntu-2404-abc"), undefined);
});

/** The API's answers in order, the last one repeated; an answer of `null` never comes, like a read that hangs. */
function api(...answers) {
  let reads = 0;
  const signals = [];
  return {
    reads: () => reads,
    signals,
    readJobs: (signal) => {
      signals.push(signal);
      const answer = answers[Math.min(reads++, answers.length - 1)];
      return answer === null ? new Promise(() => undefined) : Promise.resolve(answer);
    },
  };
}

const MESSAGE =
  /^the Actions API did not list this job \(runner blacksmith-4vcpu-ubuntu-2404-abc\) within 0\.4 s \(\d+ reads\), so its time was not measured; this is the API, not the budget$/;

// fails if: the step gives up on the first read that does not list its job yet (#1193), or stops measuring and
// deciding once the job shows up
test("the step waits for the API to list its job, then measures and decides", async () => {
  const other = { ...job, runner_name: "blacksmith-4vcpu-ubuntu-2404-xyz" };
  const late = api([], [other], [other, job]);
  const own = await waitForOwnJob(late.readJobs, job.runner_name, { timeoutMs: 5_000, pauseMs: 10 });
  assert.equal(own, job);
  assert.equal(late.reads(), 3);
  assert.equal(budgetReport(own, 3, new Date("2026-11-18T10:02:21Z")).ok, true);
  assert.equal(budgetReport(own, 2, new Date("2026-11-18T10:02:21Z")).ok, false);
});

// fails if: the step waits without a limit, or fails with a message that reads as the budget's verdict
test("the step fails naming the API when the job never shows up within the limit", async () => {
  const never = api([]);
  const started = Date.now();
  await assert.rejects(waitForOwnJob(never.readJobs, job.runner_name, { timeoutMs: 400, pauseMs: 50 }), {
    message: MESSAGE,
  });
  assert.ok(never.reads() > 1, "the step read the jobs only once");
  assert.ok(Date.now() - started < 800, `the step took ${Date.now() - started} ms for a limit of 400 ms`);
});

// fails if: the limit counts only the pauses, so slow or hanging reads stretch the wait past it (review of #1193)
test("the limit covers the reads: a read that hangs is cut at the deadline and aborted", async () => {
  const hangs = api([], null);
  const started = Date.now();
  await assert.rejects(waitForOwnJob(hangs.readJobs, job.runner_name, { timeoutMs: 400, pauseMs: 50 }), {
    message: MESSAGE,
  });
  const took = Date.now() - started;
  assert.ok(took >= 350 && took < 800, `the step took ${took} ms for a limit of 400 ms`);
  assert.equal(hangs.reads(), 2);
  assert.equal(hangs.signals.at(-1).aborted, true);
});

// fails if: the default wait outgrows a static job's whole budget of one minute
test("the default wait stays well inside a static job's budget", () => {
  assert.ok(OWN_JOB_WAIT_MS > 0 && OWN_JOB_WAIT_MS <= 30_000, `the step waits ${OWN_JOB_WAIT_MS} ms`);
});

/** Each job of a workflow, with the minutes of its Time budget step, or "run" for the job that checks the whole run. */
function workflowBudgets(file) {
  const workflow = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
  const jobs = workflow
    .slice(workflow.indexOf("\njobs:\n"))
    .split(/\n {2}(?=[a-z0-9-]+:\n)/)
    .slice(1);
  const names = jobs.map((body) => body.slice(0, body.indexOf(":")));
  return Object.fromEntries(
    jobs.map((body, index) => {
      const name = names[index];
      const last = body.trimEnd().split("\n      - ").at(-1);
      if (/node scripts\/ci-budget\.mjs --run$/m.test(last)) {
        const needs = body.match(/^ {4}needs: \[(.+)\]$/m)?.[1].split(", ");
        assert.deepEqual(needs, names.slice(0, index), `job ${name} does not wait for every other job`);
        assert.match(body, /^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m, `job ${name} does not run after a failed job`);
        // Nothing measures this job after it ends, so its timeout is its budget: a static job's minute.
        assert.match(body, /^ {4}timeout-minutes: 1$/m, `job ${name} is not held to a static job's budget`);
        return [name, "run"];
      }
      const [, title, minutes] =
        last.match(/^name: Time budget \((.+) min\)\n[\s\S]*node scripts\/ci-budget\.mjs (.+)$/m) ?? [];
      assert.ok(title && title === minutes, `job ${name} does not end with its Time budget step`);
      // The matrix jobs take each entry's budget, from scripts/ci-matrix.mjs.
      return [name, /^\$\{\{ matrix\.budget \}\}$/.test(minutes) ? "matrix" : minutes];
    }),
  );
}

// fails if: a job of the merge gate loses its budget, a budget drifts from the numbers of #1090, #1086 (one e2e shard)
// and ADR-0015, or the last job stops checking the whole duration of the others
test("every job of the merge gate ends with its time budget, and the run checks every job's whole duration", () => {
  assert.deepEqual(workflowBudgets("ci.yml"), {
    plan: "1",
    checks: "matrix",
    tests: "matrix",
    e2e: "12",
    architecture: "1",
    rust: "matrix",
    images: "matrix",
    budgets: "run",
  });
  assert.deepEqual(workflowBudgets("pr-format.yml"), { "pr-format": "1", budgets: "run" });
});
