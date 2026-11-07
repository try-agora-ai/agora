import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  ceilingMs,
  mutateSince,
  nextBaseline,
  parseResults,
  readBaseline,
  sourceOf,
  writeBaseline,
} from "./mutation-nightly.mjs";

/** A development branch with one change merged by pull request #42 and one committed straight, after `since`. */
function history(t) {
  const dir = mkdtempSync(join(tmpdir(), "mutation-nightly-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "-q", "-b", "development");
  write("apps/api/src/rule.ts", "export const rule = (n: number) => n > 1;\n");
  git("add", ".");
  git("commit", "-qm", "chore: start");
  const since = git("rev-parse", "HEAD");
  git("checkout", "-qb", "feat/42-limit");
  write(
    "apps/api/src/rule.ts",
    "export const rule = (n: number) => n > 1;\nexport const limit = (n: number) => n < 9;\n",
  );
  write("apps/api/src/rule.test.ts", "test source\n");
  git("add", ".");
  git("commit", "-qm", "feat: add the limit");
  git("checkout", "-q", "development");
  write("packages/domain/src/direct.ts", "export const direct = 1;\n");
  git("add", ".");
  git("commit", "-qm", "fix: a direct change (#77)");
  git("merge", "-q", "--no-ff", "feat/42-limit", "-m", "Merge pull request #42 from try-agora-ai/feat/42-limit");
  return { dir, git, since };
}

// fails if: a survivor or an uncovered mutant is missed in the output, or a killed one is taken for a survivor
test("the report reads the survivors and the uncovered mutants of the output", () => {
  const output = [
    "mutation: target apps/api/src/rule.ts:2-2",
    "Killed apps/api/src/rule.ts:2 EqualityOperator",
    "Survived apps/api/src/rule.ts:2 ConditionalExpression",
    "NoCoverage packages/domain/src/direct.ts:1 NumberLiteral",
    "Timeout apps/api/src/rule.ts:1 ArrowFunction",
  ].join("\n");
  assert.deepEqual(parseResults(output), [
    { status: "Survived", file: "apps/api/src/rule.ts", line: 2, mutator: "ConditionalExpression" },
    { status: "NoCoverage", file: "packages/domain/src/direct.ts", line: 1, mutator: "NumberLiteral" },
  ]);
});

// fails if: a line is credited to the wrong pull request, or a change committed with "(#N)" loses its number
test("each line names the pull request that brought it into development", (t) => {
  const { dir, since } = history(t);
  assert.equal(sourceOf(dir, since, "apps/api/src/rule.ts", 2).pr, 42);
  assert.equal(sourceOf(dir, since, "packages/domain/src/direct.ts", 1).pr, 77);
  // Older than the night: no pull request of this range, but the commit still says where it came from.
  const old = sourceOf(dir, since, "apps/api/src/rule.ts", 1);
  assert.equal(old.pr, undefined);
  assert.equal(old.commit, since);
});

// fails if: the night mutates something other than what entered since the baseline, mutates two files in one
// budget, or loses a survivor's file, line or pull request
test("the night mutates file by file what entered since the baseline, and reports each survivor", async (t) => {
  const { dir, since, git } = history(t);
  const mutated = [];
  const report = await mutateSince({
    root: dir,
    since,
    mutate: async (file) => {
      mutated.push(file);
      return file === "apps/api/src/rule.ts"
        ? {
            code: 1,
            output: "Killed apps/api/src/rule.ts:2 EqualityOperator\nSurvived apps/api/src/rule.ts:2 BooleanLiteral\n",
          }
        : { code: 0, output: "Killed packages/domain/src/direct.ts:1 NumberLiteral\n" };
    },
  });
  assert.deepEqual(mutated, ["apps/api/src/rule.ts", "packages/domain/src/direct.ts"]);
  assert.equal(report.since, since);
  assert.equal(report.head, git("rev-parse", "HEAD"));
  assert.deepEqual(report.survivors, [
    {
      status: "Survived",
      file: "apps/api/src/rule.ts",
      line: 2,
      mutator: "BooleanLiteral",
      commit: git("rev-parse", "feat/42-limit"),
      pr: 42,
    },
  ]);
  assert.deepEqual(report.unproven, []);
});

// fails if: a file whose run errs or runs out of time is reported as proven, or stops the night's other files
test("a file the run could not judge is reported unproven, and the others still run", async (t) => {
  const { dir, since } = history(t);
  const report = await mutateSince({
    root: dir,
    since,
    mutate: async (file) =>
      file === "apps/api/src/rule.ts"
        ? { code: 2, output: "mutation: target x\nmutation: time budget exceeded\n" }
        : { code: 0, output: "" },
  });
  assert.deepEqual(report.unproven, [
    { file: "apps/api/src/rule.ts", code: 2, reason: "mutation: time budget exceeded" },
  ]);
  assert.deepEqual(report.survivors, []);
});

// fails if: a night with nothing new runs the mutation or reports anything
test("nothing new since the baseline mutates nothing", async (t) => {
  const { dir, git } = history(t);
  const report = await mutateSince({
    root: dir,
    since: git("rev-parse", "HEAD"),
    mutate: async () => assert.fail("nothing to mutate"),
  });
  assert.deepEqual(report.survivors, []);
  assert.deepEqual(report.unproven, []);
});

// fails if: the step holds the CI lock past its ceiling, a file gets more than the time left, or a file the ceiling cut
// vanishes instead of being listed with no proof (ADR-0114)
test("the ceiling cuts the step, and the files it leaves are listed with no proof", async (t) => {
  const { dir, since } = history(t);
  let clock = 0;
  const budgets = [];
  const report = await mutateSince({
    root: dir,
    since,
    ceiling: 30 * 60_000,
    now: () => clock,
    mutate: async (_file, budget) => {
      budgets.push(budget);
      clock += 31 * 60_000;
      return { code: 0, output: "" };
    },
  });
  assert.deepEqual(budgets, [600_000]);
  assert.deepEqual(report.proven, ["apps/api/src/rule.ts"]);
  assert.deepEqual(report.unproven, [
    { file: "packages/domain/src/direct.ts", code: null, reason: "not reached: the ceiling of 30 min ran out" },
  ]);
  const short = [];
  await mutateSince({
    root: dir,
    since,
    ceiling: 2 * 60_000,
    now: () => 0,
    mutate: async (_file, budget) => {
      short.push(budget);
      return { code: 0, output: "" };
    },
  });
  assert.deepEqual(short, [120_000, 120_000]);
});

// fails if: a file proven clean is mutated again while unchanged, or one changed since its proof is skipped
test("a file proven clean since the baseline runs again only if it changed", async (t) => {
  const { dir, since, git } = history(t);
  const head = git("rev-parse", "HEAD");
  const mutated = [];
  const mutate = async (file) => {
    mutated.push(file);
    return { code: 0, output: "" };
  };
  await mutateSince({ root: dir, since, mutate, proven: { "apps/api/src/rule.ts": head } });
  assert.deepEqual(mutated, ["packages/domain/src/direct.ts"]);
  mutated.length = 0;
  await mutateSince({ root: dir, since, mutate, proven: { "apps/api/src/rule.ts": since } });
  assert.deepEqual(mutated, ["apps/api/src/rule.ts", "packages/domain/src/direct.ts"]);
});

// fails if: the baseline moves with survivors or files left unproven, forgets what was proven, or moves with a report
// that started elsewhere (ADR-0114)
test("the baseline advances only on a clean report, and keeps what a red one proved", () => {
  const baseline = { sha: "base", proven: { "a.ts": "old" } };
  const report = { since: "base", head: "head", survivors: [], unproven: [], proven: ["b.ts"] };
  assert.deepEqual(nextBaseline(baseline, report), { sha: "head", proven: {} });
  const survivor = { status: "Survived", file: "c.ts", line: 1, mutator: "X", commit: "c", pr: 1 };
  assert.deepEqual(nextBaseline(baseline, { ...report, survivors: [survivor] }), {
    sha: "base",
    proven: { "a.ts": "old", "b.ts": "head" },
  });
  const cut = { file: "d.ts", code: null, reason: "not reached" };
  assert.equal(nextBaseline(baseline, { ...report, unproven: [cut] }).sha, "base");
  assert.equal(nextBaseline(baseline, { ...report, since: "elsewhere" }), baseline);
});

// fails if: a broken baseline file stops the night, or the ceiling cannot be configured
test("the baseline file and the ceiling read safely", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutation-baseline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state/mutation-baseline");
  assert.equal(readBaseline(path), undefined);
  writeBaseline({ sha: "abc", proven: { "x.ts": "def" } }, path);
  assert.deepEqual(readBaseline(path), { sha: "abc", proven: { "x.ts": "def" } });
  writeFileSync(path, "{ broken");
  assert.equal(readBaseline(path), undefined);
  assert.equal(ceilingMs({}), 90 * 60_000);
  assert.equal(ceilingMs({ AGORA_MUTATION_NIGHTLY_MINUTES: "15" }), 15 * 60_000);
  assert.equal(ceilingMs({ AGORA_MUTATION_NIGHTLY_MINUTES: "nope" }), 90 * 60_000);
});
