// `node scripts/ci-shadow.mjs [--days 14] [--json]` (#1083): while GitHub Actions runs in shadow on Blacksmith, compares
// it with the `local-ci` status, the gate (ADR-0087), commit by commit. Lists the commits where the two disagree, and
// p50 and p95 of each, measured only on the commits that have both verdicts, so the two numbers describe the same work.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const LOCAL_CONTEXT = "local-ci";
/** The workflows that verify a commit; the manual ones (skills, stale branches) say nothing about it. */
const VERIFYING_WORKFLOWS = new Set(["CI", "Pull request format"]);
const FETCHES_AT_ONCE = 8;

const seconds = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 1000);

/**
 * The newest final `local-ci` status of a commit, timed from the `pending` that run posted just before it.
 * @param {Array<{ context: string, state: string, created_at: string }>} statuses newest first, as the API lists them
 * @returns {{ state: string, seconds: number | null } | null} null while there is no verdict
 */
export function localCiOutcome(statuses) {
  const own = statuses.filter(({ context }) => context === LOCAL_CONTEXT);
  const finalAt = own.findIndex(({ state }) => state !== "pending");
  if (finalAt === -1) return null;
  const final = own[finalAt];
  const started = own.slice(finalAt + 1).find(({ state }) => state === "pending");
  return { state: final.state, seconds: started ? seconds(started.created_at, final.created_at) : null };
}

/**
 * The verdict of Actions on a commit: the newest run of each verifying workflow, red when any of them is red. Newest by
 * the start of its latest attempt: `run_attempt` counts attempts within one run, while `edited`, `reopened` and a
 * dispatch make new runs on the same commit. A cancelled run was replaced by a newer push and is no verdict.
 * The time is the slowest of those runs: the workflows start together on a push, and one started later by another
 * event (a description edited the next day) must not add the wait in between.
 * @returns {{ state: "success" | "failure" | "pending", seconds: number | null } | null}
 */
export function actionsOutcome(runs) {
  const newest = new Map();
  for (const each of runs) {
    if (!VERIFYING_WORKFLOWS.has(each.name) || each.conclusion === "cancelled") continue;
    const known = newest.get(each.name);
    if (!known || each.run_started_at > known.run_started_at) newest.set(each.name, each);
  }
  const chosen = [...newest.values()];
  if (chosen.length === 0) return null;
  if (chosen.some(({ status }) => status !== "completed")) return { state: "pending", seconds: null };
  const red = chosen.some(({ conclusion }) => conclusion !== "success" && conclusion !== "skipped");
  const slowest = Math.max(...chosen.map((each) => seconds(each.run_started_at, each.updated_at)));
  return { state: red ? "failure" : "success", seconds: slowest };
}

/** Nearest rank: the value below which `p` percent of the measurements fall. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((sorted.length * p) / 100) - 1)];
}

const JUDGED = new Set(["success", "failure"]);

/**
 * `error` on local-ci means the machine could not judge the code (ci-local.mjs), so it is listed apart and is neither a
 * divergence nor a measurement.
 */
export function shadowReport(rows) {
  const both = rows.filter(({ local, actions }) => local && actions);
  const compared = both.filter(({ local, actions }) => JUDGED.has(local.state) && JUDGED.has(actions.state));
  // Only the commits timed on both sides, so the two percentiles describe the same commits.
  const timed = compared.filter(({ local, actions }) => local.seconds !== null && actions.seconds !== null);
  const times = (side) => timed.map((row) => row[side].seconds);
  const summary = (side) => ({ p50: percentile(times(side), 50), p95: percentile(times(side), 95) });
  return {
    compared: compared.length,
    divergences: compared
      .filter(({ local, actions }) => local.state !== actions.state)
      .map(({ sha, local, actions }) => ({ sha, local: local.state, actions: actions.state })),
    unjudged: both.filter((row) => !compared.includes(row)).map(({ sha }) => sha),
    onlyLocal: rows.filter(({ local, actions }) => local && !actions).map(({ sha }) => sha),
    onlyActions: rows.filter(({ local, actions }) => !local && actions).map(({ sha }) => sha),
    local: summary("local"),
    actions: summary("actions"),
  };
}

const run = promisify(execFile);
const gh = async (...args) => (await run("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout;
const jsonLines = (text) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

async function collect(days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const runs = jsonLines(
    await gh(
      "api",
      "--paginate",
      `repos/{owner}/{repo}/actions/runs?created=>=${since}&per_page=100`,
      "--jq",
      ".workflow_runs[] | {name, head_sha, status, conclusion, run_attempt, run_started_at, updated_at}",
    ),
  );
  // Every commit of a pull request touched in the window: local-ci only runs on those. GraphQL refuses the commits of
  // hundreds of pull requests in one query, so this goes through REST, one pull request at a time.
  const pulls = jsonLines(
    await gh(
      "api",
      "--paginate",
      "repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=100",
      "--jq",
      `.[] | select(.updated_at >= "${since}") | .number`,
    ),
  );
  const prCommits = (
    await inPool(pulls, (number) =>
      gh("api", "--paginate", `repos/{owner}/{repo}/pulls/${number}/commits?per_page=100`, "--jq", ".[].sha"),
    )
  ).flatMap((text) => text.split("\n").filter(Boolean));
  const shas = [...new Set([...runs.map(({ head_sha }) => head_sha), ...prCommits])];
  const rows = await inPool(shas, async (sha) => {
    const statuses = JSON.parse(await gh("api", `repos/{owner}/{repo}/commits/${sha}/statuses?per_page=100`));
    return { sha, local: localCiOutcome(statuses), actions: actionsOutcome(runs.filter((r) => r.head_sha === sha)) };
  });
  return { since, rows: rows.filter(({ local, actions }) => local || actions) };
}

async function inPool(items, work) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: FETCHES_AT_ONCE }, worker));
  return results;
}

function markdown({ since, days, report }) {
  const short = (sha) => `\`${sha.slice(0, 9)}\``;
  const list = (shas) => (shas.length === 0 ? "none" : shas.map(short).join(", "));
  const lines = [
    `## Actions (Blacksmith) vs local-ci, ${days} days since ${since}`,
    "",
    `Commits with both verdicts: ${report.compared}`,
    "",
    "| CI | p50 (s) | p95 (s) |",
    "| --- | --- | --- |",
    `| local-ci | ${report.local.p50 ?? "-"} | ${report.local.p95 ?? "-"} |`,
    `| Actions | ${report.actions.p50 ?? "-"} | ${report.actions.p95 ?? "-"} |`,
    "",
    `### Divergences (${report.divergences.length})`,
    "",
  ];
  if (report.divergences.length === 0) lines.push("none");
  else {
    lines.push("| Commit | local-ci | Actions |", "| --- | --- | --- |");
    for (const { sha, local, actions } of report.divergences) lines.push(`| ${short(sha)} | ${local} | ${actions} |`);
  }
  lines.push(
    "",
    `local-ci could not judge (error) or Actions still running: ${list(report.unjudged)}`,
    // Until Actions runs on every pull request, nearly every commit has local-ci only: the count says it, --json lists it.
    `Commits with local-ci only: ${report.onlyLocal.length}; with Actions only: ${report.onlyActions.length}`,
  );
  return lines.join("\n");
}

if (import.meta.main) {
  const { values } = (await import("node:util")).parseArgs({
    options: { days: { type: "string", default: "14" }, json: { type: "boolean", default: false } },
  });
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1) {
    console.error("Usage: node scripts/ci-shadow.mjs [--days <whole days>] [--json]");
    process.exit(2);
  }
  const { since, rows } = await collect(days);
  const report = shadowReport(rows);
  console.log(values.json ? JSON.stringify({ since, days, rows, report }, null, 2) : markdown({ since, days, report }));
}
