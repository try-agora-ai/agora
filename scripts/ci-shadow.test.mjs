import assert from "node:assert/strict";
import { test } from "node:test";
import { actionsOutcome, localCiOutcome, percentile, shadowReport } from "./ci-shadow.mjs";

// The statuses endpoint lists the newest first.
const status = (state, at, context = "local-ci") => ({ context, state, created_at: at });
const run = (name, conclusion, started, updated, attempt = 1) => ({
  name,
  status: "completed",
  conclusion,
  run_attempt: attempt,
  run_started_at: started,
  updated_at: updated,
});

// fails if: a pending status counts as the verdict, or the time is measured from an older run of local-ci
test("local-ci is the newest final status, timed from the pending just before it", () => {
  const statuses = [
    status("success", "2026-11-17T10:07:30Z"),
    status("success", "2026-11-17T10:06:00Z", "nightly"),
    status("pending", "2026-11-17T10:00:00Z"),
    status("failure", "2026-11-17T09:30:00Z"),
    status("pending", "2026-11-17T09:20:00Z"),
  ];
  assert.deepEqual(localCiOutcome(statuses), { state: "success", seconds: 450 });
});

// fails if: a run still going counts as a verdict
test("local-ci that only says pending has no verdict yet", () => {
  assert.equal(localCiOutcome([status("pending", "2026-11-17T10:00:00Z")]), null);
});

// fails if: a red pr-format hides behind a green CI, or the time is not the slowest of the workflows
test("Actions fails when any of its workflows fails, timed by its slowest workflow", () => {
  const runs = [
    run("CI", "success", "2026-11-17T10:00:10Z", "2026-11-17T10:02:10Z"),
    run("Pull request format", "failure", "2026-11-17T10:00:05Z", "2026-11-17T10:00:35Z"),
  ];
  assert.deepEqual(actionsOutcome(runs), { state: "failure", seconds: 120 });
});

// fails if: the idle time between two events on the same commit (a description edited the next day) counts as CI time
test("Actions time leaves out the wait between workflows started by different events", () => {
  const runs = [
    run("CI", "success", "2026-11-17T10:00:00Z", "2026-11-17T10:02:00Z"),
    run("Pull request format", "success", "2026-11-18T10:00:00Z", "2026-11-18T10:00:30Z"),
  ];
  assert.deepEqual(actionsOutcome(runs), { state: "success", seconds: 120 });
});

// fails if: a run with more attempts wins over a newer run of the same workflow (run_attempt counts within one run)
test("Actions reads the newest run of each workflow, whatever its attempt number", () => {
  const runs = [
    run("Pull request format", "failure", "2026-11-17T10:00:00Z", "2026-11-17T10:00:30Z", 1),
    run("Pull request format", "success", "2026-11-16T10:00:00Z", "2026-11-16T10:00:30Z", 2),
  ];
  assert.deepEqual(actionsOutcome(runs), { state: "failure", seconds: 30 });
});

// fails if: an earlier attempt or a cancelled run decides the verdict
test("Actions reads the newest attempt of each workflow and ignores cancelled runs", () => {
  const runs = [
    run("CI", "success", "2026-11-17T10:05:00Z", "2026-11-17T10:06:30Z", 2),
    run("CI", "failure", "2026-11-17T10:00:00Z", "2026-11-17T10:01:00Z", 1),
    run("Pull request format", "cancelled", "2026-11-17T10:00:00Z", "2026-11-17T10:00:10Z"),
    run("Stale branches", "failure", "2026-11-17T10:00:00Z", "2026-11-17T10:00:10Z"),
  ];
  assert.deepEqual(actionsOutcome(runs), { state: "success", seconds: 90 });
  assert.equal(actionsOutcome([run("CI", "cancelled", "2026-11-17T10:00:00Z", "2026-11-17T10:00:10Z")]), null);
});

// fails if: the rank is off by one at either end
test("percentile is the nearest rank", () => {
  const values = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(percentile(values, 50), 5);
  assert.equal(percentile(values, 95), 10);
  assert.equal(percentile([], 50), null);
});

// fails if: a divergence is missed, `error` reads as a red diff, or a commit enters the percentiles of one CI and not
// of the other (one CI only, or a time missing on one side)
test("the report lists divergences and times both CIs only on the commits where both have a time", () => {
  const rows = [
    { sha: "aaaaaaa1", local: { state: "success", seconds: 400 }, actions: { state: "success", seconds: 100 } },
    { sha: "bbbbbbb2", local: { state: "success", seconds: 500 }, actions: { state: "failure", seconds: 60 } },
    { sha: "ccccccc3", local: { state: "failure", seconds: 300 }, actions: { state: "failure", seconds: 120 } },
    { sha: "ddddddd4", local: { state: "error", seconds: 5 }, actions: { state: "success", seconds: 110 } },
    { sha: "eeeeeee5", local: null, actions: { state: "success", seconds: 999 } },
    { sha: "fffffff6", local: { state: "success", seconds: 999 }, actions: null },
    { sha: "ggggggg7", local: { state: "success", seconds: null }, actions: { state: "success", seconds: 1000 } },
  ];
  assert.deepEqual(shadowReport(rows), {
    compared: 4,
    divergences: [{ sha: "bbbbbbb2", local: "success", actions: "failure" }],
    unjudged: ["ddddddd4"],
    onlyLocal: ["fffffff6"],
    onlyActions: ["eeeeeee5"],
    local: { p50: 400, p95: 500 },
    actions: { p50: 100, p95: 120 },
  });
});
