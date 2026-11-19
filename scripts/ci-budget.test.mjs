import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { budgetReport, ownJob } from "./ci-budget.mjs";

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

// fails if: the step reads the duration of another job of the run, one of the matrix's siblings
test("the job is the one that runs on this runner", () => {
  const other = { ...job, runner_name: "blacksmith-4vcpu-ubuntu-2404-xyz" };
  assert.equal(ownJob([other, job], "blacksmith-4vcpu-ubuntu-2404-abc"), job);
  assert.throws(() => ownJob([other], "blacksmith-4vcpu-ubuntu-2404-abc"), /no job of this run runs on/);
});

// fails if: a job of ci.yml loses its budget, or a budget drifts from the numbers of #1090 and ADR-0015
test("every job of ci.yml ends with its time budget", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const jobs = workflow
    .slice(workflow.indexOf("\njobs:\n"))
    .split(/\n {2}(?=[a-z0-9-]+:\n)/)
    .slice(1);
  const budgets = Object.fromEntries(
    jobs.map((body) => {
      const name = body.slice(0, body.indexOf(":"));
      const last = body.trimEnd().split("\n      - ").at(-1);
      assert.match(last, /^name: Time budget\n/, `job ${name} does not end with the Time budget step`);
      const minutes = last.match(/node scripts\/ci-budget\.mjs (.+)$/m)[1];
      // The matrix jobs take each entry's budget, from scripts/ci-matrix.mjs.
      return [name, /^\$\{\{ matrix\.budget \}\}$/.test(minutes) ? "matrix" : minutes];
    }),
  );
  assert.deepEqual(budgets, {
    plan: "1",
    checks: "matrix",
    tests: "matrix",
    e2e: "5",
    architecture: "1",
    rust: "3",
    images: "4",
  });
});
