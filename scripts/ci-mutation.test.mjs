import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { prepareAndMutate, runDailyMutation } from "./ci-mutation.mjs";

const MUTATION_ISSUE = "Mutantes sobreviventes na development";
const RUN = "https://github.com/try-agora-ai/agora/actions/runs/7";
const SURVIVOR = {
  file: "packages/domain/src/a.ts",
  line: 3,
  mutator: "ConditionalExpression",
  status: "Survived",
  pr: 42,
};

const scene = ({ baseline, code = 0, report, github = () => undefined } = {}) => {
  const seen = { since: [], baselines: [], reports: [], resolved: [], logs: [] };
  const run = () =>
    runDailyMutation({
      sha: "head",
      runUrl: RUN,
      baseline,
      mutate: async (since) => {
        seen.since.push(since);
        return code;
      },
      readReport: () => (typeof report === "function" ? report() : report),
      writeBaseline: (each) => seen.baselines.push(each),
      report: (title, body) => {
        github();
        seen.reports.push({ title, body });
      },
      resolve: (title) => {
        github();
        seen.resolved.push(title);
      },
      log: (text) => seen.logs.push(text),
    });
  return { seen, run };
};

const clean = (since) => ({ since, head: "head", survivors: [], unproven: [], proven: ["packages/domain/src/a.ts"] });

// fails if: the mutation starts from somewhere other than its baseline, or a clean day does not move the baseline to
// the day's commit and close the issue
test("a clean day mutates from the baseline, moves it to the day's commit and closes the survivors issue", async () => {
  const { seen, run } = scene({ baseline: { sha: "base", proven: {} }, report: clean("base") });
  assert.equal(await run(), true);
  assert.deepEqual(seen.since, ["base"]);
  assert.deepEqual(seen.baselines, [{ sha: "head", proven: {} }]);
  assert.deepEqual(seen.resolved, [MUTATION_ISSUE]);
});

// fails if: the first day, with no baseline (a cache that expired), mutates from an old commit instead of seeding
test("with no baseline the day seeds it at its own commit and mutates nothing before it", async () => {
  const { seen, run } = scene({ report: clean("head") });
  assert.equal(await run(), true);
  assert.deepEqual(seen.since, ["head"]);
  assert.deepEqual(seen.baselines[0], { sha: "head", proven: {} });
});

// fails if: a survivor does not reach its issue with the file, the line and the pull request, or moves the baseline
test("a survivor opens the survivors issue and keeps the baseline, remembering the files proven clean", async () => {
  const report = { since: "base", head: "head", survivors: [SURVIVOR], unproven: [], proven: ["packages/b.ts"] };
  const { seen, run } = scene({ baseline: { sha: "base", proven: {} }, code: 1, report });
  assert.equal(await run(), false);
  assert.deepEqual(seen.baselines, [{ sha: "base", proven: { "packages/b.ts": "head" } }]);
  assert.equal(seen.reports.length, 1);
  assert.equal(seen.reports[0].title, MUTATION_ISSUE);
  assert.match(seen.reports[0].body, /`packages\/domain\/src\/a\.ts:3` \| ConditionalExpression \| Survived \| #42/);
});

// fails if: a run that crashed before writing its report, or left one of another commit, passes as a quiet day
test("a run with no report of its own commit is red and says so in the survivors issue", async () => {
  for (const report of [undefined, { ...clean("base"), head: "other" }]) {
    const { seen, run } = scene({ baseline: { sha: "base", proven: {} }, code: 2, report });
    assert.equal(await run(), false);
    assert.deepEqual(seen.baselines, []);
    assert.equal(seen.reports.length, 1);
    assert.match(seen.reports[0].body, /não terminou em `head` \(exit 2\)/);
    assert.match(seen.reports[0].body, /actions\/runs\/7/);
  }
});

// fails if: GitHub's issues being away loses the baseline or turns a clean day red
test("an issue that cannot be updated is logged; the baseline still moves", async () => {
  const { seen, run } = scene({
    baseline: { sha: "base", proven: {} },
    report: clean("base"),
    github: () => {
      throw new Error("gh: 502");
    },
  });
  assert.equal(await run(), true);
  assert.deepEqual(seen.baselines, [{ sha: "head", proven: {} }]);
  assert.deepEqual(seen.logs, ["could not update the issue: gh: 502"]);
});

// fails if: the schedule or the baseline's cache go missing, or a run elsewhere than development moves the baseline
test("the workflow mutates development every day and keeps the baseline in the cache", () => {
  const workflow = readFileSync(new URL("../.github/workflows/mutation.yml", import.meta.url), "utf8");
  assert.match(workflow, /\n {2}schedule:\n(?: {4}#.*\n)* {4}- cron: "[^"]+"\n/);
  assert.match(workflow, /\n {4}if: github\.ref == 'refs\/heads\/development'\n/);
  assert.match(workflow, /restore-keys: mutation-baseline-\n/);
  assert.match(workflow, /key: mutation-baseline-\$\{\{ github\.run_id \}\}\n/);
  assert.match(workflow, /run: node scripts\/ci-mutation\.mjs\n/);
});

// fails if: a first day that crashes leaves no baseline, so every later day starts again from its own commit
test("a first day that crashes still seeds the baseline at its commit", async () => {
  const { seen, run } = scene({ code: 2 });
  assert.equal(await run(), false);
  assert.deepEqual(seen.baselines, [{ sha: "head", proven: {} }]);
});

// fails if: a mutation process that exits red after writing a clean report passes as a clean day, moves the baseline or
// closes the issue
test("a red exit with a clean report is a red day that proves nothing", async () => {
  const { seen, run } = scene({ baseline: { sha: "base", proven: {} }, code: 1, report: clean("base") });
  assert.equal(await run(), false);
  assert.deepEqual(seen.baselines, []);
  assert.deepEqual(seen.resolved, []);
  assert.match(seen.reports[0].body, /não terminou em `head` \(exit 1\)/);
});

// fails if: the mutation runs the Temporal tests without their prepared binaries, or a failed preparation stops the
// workflow before the day can report itself red to the survivors issue (#1139)
test("Temporal's binaries are prepared before the mutation, and a failed preparation is the day's red exit", async () => {
  const calls = [];
  const runner = (codes) => (command, args) => {
    calls.push([command, ...args].join(" "));
    return codes.shift();
  };
  assert.equal(prepareAndMutate("base", runner([0, 1])), 1);
  assert.deepEqual(calls, ["bun run temporal:prepare", "node scripts/mutation-nightly.mjs base"]);
  calls.length = 0;
  assert.equal(prepareAndMutate("base", runner([3])), 3);
  assert.deepEqual(calls, ["bun run temporal:prepare"]);
  assert.equal(prepareAndMutate("base", runner([null])), 2);

  const { seen, run } = scene({ baseline: { sha: "base", proven: {} }, code: 3 });
  assert.equal(await run(), false);
  assert.deepEqual(seen.baselines, []);
  assert.match(seen.reports[0].body, /\(exit 3\)/);
});
