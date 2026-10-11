import assert from "node:assert/strict";
import { test } from "node:test";
import { findStaleBranches, ISSUE_LABEL, ISSUE_TITLE, renderReport } from "./report-stale-branches.mjs";

const now = new Date("2026-10-31T09:00:00Z");
const branch = (name, committedAt, openPullRequests = 0) => ({ name, committedAt, openPullRequests });

test("a branch without an open pull request and without a commit for more than 14 days is stale", () => {
  const stale = findStaleBranches(
    [
      branch("feat/1-old", "2026-10-01T09:00:00Z"),
      branch("feat/2-older", "2026-09-01T09:00:00Z"),
      branch("feat/3-fresh", "2026-10-30T09:00:00Z"),
      branch("feat/4-exactly-14-days", "2026-10-17T09:00:00Z"),
      branch("feat/5-15-days", "2026-10-16T08:59:00Z"),
    ],
    now,
  );
  assert.deepEqual(
    stale.map(({ name, days }) => [name, days]),
    [
      ["feat/2-older", 60],
      ["feat/1-old", 30],
      ["feat/5-15-days", 15],
    ],
  );
});

// fails if: the report lists a branch that has a pull request open, or one of the two fixed branches
test("branches with an open pull request, development and main are never listed", () => {
  const stale = findStaleBranches(
    [
      branch("feat/1-in-review", "2026-01-01T00:00:00Z", 1),
      branch("development", "2026-01-01T00:00:00Z"),
      branch("main", "2026-01-01T00:00:00Z"),
    ],
    now,
  );
  assert.deepEqual(stale, []);
});

test("the report is a table with one row per branch, says it deleted nothing and says what to do", () => {
  const body = renderReport(findStaleBranches([branch("feat/1-old", "2026-10-01T09:00:00Z")], now), now);
  assert.match(body, /^Relatório de 2026-10-31/);
  assert.match(body, /nenhuma branch foi apagada/);
  assert.ok(body.includes("| `feat/1-old` | 2026-10-01 | 30 |"));
  assert.match(body, /git push origin --delete <branch>/);
});

test("the issue is found again by a fixed title and label", () => {
  assert.equal(ISSUE_LABEL, "housekeeping");
  assert.match(ISSUE_TITLE, /^Limpeza: branches sem pull request/);
});
