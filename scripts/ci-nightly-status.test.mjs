import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { reportNightly, verdict } from "./ci-nightly-status.mjs";

const RUN = "https://github.com/try-agora-ai/agora/actions/runs/1";
const green = {
  plan: { result: "success" },
  checks: { result: "success" },
  tests: { result: "success" },
  e2e: { result: "success" },
  rust: { result: "success" },
};

// fails if: a job that did not pass (red, skipped or cancelled) still turns the commit green
test("only a run where every job passed is a success; skipped and cancelled jobs are a failure", () => {
  assert.deepEqual(verdict(green), { state: "success", description: "whole suite passed", failed: [] });
  assert.deepEqual(
    verdict({ ...green, e2e: { result: "failure" }, rust: { result: "cancelled" }, tests: { result: "skipped" } }),
    { state: "failure", description: "failed: tests, e2e, rust", failed: ["tests", "e2e", "rust"] },
  );
  assert.equal(verdict({}).state, "failure");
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
  red.run({ ...green, e2e: { result: "failure" } });
  assert.equal(red.seen.reports.length, 1);
  assert.equal(red.seen.reports[0].title, "Rodada noturna vermelha na development");
  assert.match(red.seen.reports[0].body, /`abc`/);
  assert.match(red.seen.reports[0].body, /\*\*e2e\*\*/);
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
  run({ ...green, e2e: { result: "failure" } });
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

// fails if: a job added to ci.yml is left out of the status, which then turns green without it, or the status job is
// skipped by a red job, or runs on a pull request, whose plan is not the whole suite
test("the nightly job waits for every other job of ci.yml, red ones too, and never runs on a pull request", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const jobs = [...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map(([, id]) => id);
  const nightly = workflow.slice(workflow.indexOf("\n  nightly:\n"));
  const needs = /\n {4}needs: \[([^\]]*)\]\n/
    .exec(nightly)[1]
    .split(",")
    .map((id) => id.trim());
  // #1090: `budgets` included, so a job over its budget after its own Time budget step turns the status red too.
  assert.deepEqual([...needs].sort(), jobs.filter((id) => id !== "nightly").sort());
  assert.match(nightly, /\n {4}if: always\(\) && github\.event_name != 'pull_request'\n/);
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
