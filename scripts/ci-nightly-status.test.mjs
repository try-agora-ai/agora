import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { judgeRun, reportNightly, verdict } from "./ci-nightly-status.mjs";

const RUN = "https://github.com/try-agora-ai/agora/actions/runs/1";
const green = [
  { name: "Plan the jobs", conclusion: "success" },
  { name: "static", conclusion: "success" },
  { name: "test packages/api", conclusion: "success" },
  { name: "End-to-end journeys (1/4)", conclusion: "success" },
  { name: "End-to-end journeys (2/4)", conclusion: "success" },
  { name: "rust", conclusion: "success" },
  { name: "Time budgets", conclusion: "success" },
];
const failing = (conclusions) =>
  green.map((job) => (job.name in conclusions ? { ...job, conclusion: conclusions[job.name] } : job));

// fails if: a job that did not pass (red, skipped, cancelled or over its budget) still turns the commit green
test("only a run where every job passed is a success; skipped and cancelled jobs are a failure", () => {
  assert.deepEqual(verdict(green), { state: "success", description: "whole suite passed", failed: [] });
  assert.deepEqual(
    verdict(failing({ "test packages/api": "skipped", "End-to-end journeys (2/4)": "failure", rust: "cancelled" })),
    {
      state: "failure",
      description: "failed: test packages/api, End-to-end journeys (2/4), rust",
      failed: ["test packages/api", "End-to-end journeys (2/4)", "rust"],
    },
  );
  // #1090: a job over its budget only after its own Time budget step fails the Time budgets job, and so the status.
  assert.equal(verdict(failing({ "Time budgets": "failure" })).state, "failure");
  assert.equal(verdict([]).state, "failure");
});

const done = { run_attempt: 1, status: "completed" };

// fails if: a rerun's attempt is judged by an older event, a jobs list read before the run's end turns it green, or a
// run that concluded red publishes success on jobs that all look green
test("only the completed attempt of the event is judged, and only a successful run reaching its last job is green", () => {
  const event = { attempt: 1, conclusion: "success" };
  assert.deepEqual(judgeRun(event, [done, done], green), {
    state: "success",
    description: "whole suite passed",
    failed: [],
  });
  assert.match(judgeRun(event, [done, { run_attempt: 2, status: "queued" }], green).skip, /attempt 1/);
  assert.match(judgeRun(event, [{ run_attempt: 1, status: "in_progress" }, done], green).skip, /in_progress/);
  assert.deepEqual(judgeRun(event, [done, done], [{ name: "Plan the jobs", conclusion: "success" }]).failed, [
    "Time budgets (did not run)",
  ]);
  assert.deepEqual(judgeRun({ attempt: 1, conclusion: "failure" }, [done, done], green), {
    state: "failure",
    description: "failed: the run (failure)",
    failed: ["the run (failure)"],
  });
  assert.equal(judgeRun(event, [done, done], []).state, "failure");
});

const scene = ({ head = true, github = () => undefined } = {}) => {
  const seen = { order: [], statuses: [], reports: [], resolved: [], logs: [] };
  const run = (result) =>
    reportNightly({
      sha: "abc",
      verdict: verdict(result),
      runUrl: RUN,
      isDevelopmentHead: () => head,
      status: (sha, state, description, url) => {
        seen.order.push("status");
        seen.statuses.push([sha, state, description, url]);
      },
      report: (title, body) => {
        seen.order.push("issue");
        github();
        seen.reports.push({ title, body });
      },
      resolve: (title, body) => {
        seen.order.push("issue");
        github();
        seen.resolved.push({ title, body });
      },
      log: (text) => seen.logs.push(text),
    });
  return { seen, run };
};

// fails if: the status is not on the exact commit, or the issue is touched before it
test("the verdict is the nightly status of the commit, before any issue", () => {
  const { seen, run } = scene();
  run(green);
  assert.deepEqual(seen.statuses, [["abc", "success", "whole suite passed", RUN]]);
  assert.deepEqual(seen.order, ["status", "issue"]);
});

// fails if: a red run does not file the base as red, or a green one leaves the issue open
test("a red run files the base as red with the failed jobs and the run; a green one closes the issue", () => {
  const red = scene();
  red.run(failing({ "End-to-end journeys (1/4)": "failure" }));
  assert.equal(red.seen.reports.length, 1);
  assert.equal(red.seen.reports[0].title, "Rodada noturna vermelha na development");
  assert.match(red.seen.reports[0].body, /`abc`/);
  assert.match(red.seen.reports[0].body, /\*\*End-to-end journeys \(1\/4\)\*\*/);
  assert.match(red.seen.reports[0].body, /actions\/runs\/1/);

  const fixed = scene();
  fixed.run(green);
  assert.deepEqual(
    fixed.seen.resolved.map(({ title }) => title),
    ["Rodada noturna vermelha na development"],
  );
  assert.equal(fixed.seen.reports.length, 0);
});

// fails if: an older commit, finishing after a newer one, reopens or closes the issue with a verdict of the past
test("a commit that is no longer development's head gets its status and leaves the issue alone", () => {
  const { seen, run } = scene({ head: false });
  run(failing({ "End-to-end journeys (1/4)": "failure" }));
  assert.deepEqual(seen.order, ["status"]);
});

// fails if: GitHub's issues being away turns the run's result into an exception
test("an issue that cannot be updated is logged and the status stays", () => {
  const { seen, run } = scene({
    github: () => {
      throw new Error("gh: 502");
    },
  });
  run(green);
  assert.deepEqual(
    seen.statuses.map(([, state]) => state),
    ["success"],
  );
  assert.deepEqual(seen.logs, ["could not update the issue: gh: 502"]);
});

// fails if: the status is published from inside the run it judges, before that run's cleanup and time budgets are
// settled, or from a pull request's run, whose plan is not the whole suite
test("the nightly status is published once the CI run has completed, never for a pull request", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(ci, /^name: CI$/m);
  assert.doesNotMatch(ci, /ci-nightly-status/);
  const nightly = readFileSync(new URL("../.github/workflows/nightly-status.yml", import.meta.url), "utf8");
  assert.match(nightly, /\non:\n {2}workflow_run:\n {4}workflows: \[CI\]\n {4}types: \[completed\]\n/);
  assert.match(nightly, /\n {4}if: github\.event\.workflow_run\.event != 'pull_request'\n/);
  assert.match(nightly, /\n {10}RUN_ATTEMPT: \$\{\{ github\.event\.workflow_run\.run_attempt \}\}\n/);
  assert.match(nightly, /\n {10}RUN_CONCLUSION: \$\{\{ github\.event\.workflow_run\.conclusion \}\}\n/);
  assert.match(nightly, /\n {10}HEAD_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}\n/);
  assert.match(nightly, /run: node scripts\/ci-nightly-status\.mjs\n/);
});

// fails if: the journeys go back to one job, or a red shard cancels the others before they report
test("the journeys run in shards that do not stop each other", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const e2e = workflow.slice(workflow.indexOf("\n  e2e:\n"), workflow.indexOf("\n  architecture:\n"));
  assert.match(e2e, /\n {6}fail-fast: false\n {6}matrix:\n {8}shard: \[1, 2, 3, 4\]\n/);
  assert.match(
    e2e,
    /\n {10}specs=\$\(node scripts\/e2e-shards\.mjs \$\{\{ matrix\.shard \}\} 4\)\n {10}bun run test:e2e \$specs\n/,
  );
});
