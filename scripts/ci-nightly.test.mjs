import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { issueBody, lastGreen, MUTATION_ISSUE, mutationIssueBody, runNightly } from "./ci-nightly.mjs";

const scene = (code, mutation) => {
  const seen = { reports: [], closed: 0, statuses: [], resolvedAll: [] };
  return {
    seen,
    run: () =>
      runNightly({
        sha: "abc",
        plan: () => [{ name: "e2e", command: ["e2e"] }],
        settler: () => async () => ({ passed: false, notes: [] }),
        report: (title, body) => seen.reports.push({ title, body }),
        resolve: (title) => {
          seen.resolved = title;
          seen.resolvedAll.push(title);
        },
        status: (sha, state) => seen.statuses.push([sha, state]),
        log: () => undefined,
        mutationReport: () => mutation,
        prepare: async ({ ownInfra }) => {
          seen.ownInfra = ownInfra;
          return {
            dir: "/ci",
            exec: async () => ({ code, output: "the end of it" }),
            close: async () => {
              seen.closed += 1;
            },
          };
        },
      }),
  };
};

// fails if: a red night is silent, a green one files an issue or leaves the old one saying the base is red, or a run keeps its infrastructure afterwards
test("a red night reports to one issue and a green one closes it", async () => {
  const red = scene(1);
  assert.equal(await red.run(), false);
  assert.equal(red.seen.reports.length, 1);
  assert.match(red.seen.reports[0].title, /Rodada noturna/);
  assert.match(red.seen.reports[0].body, /the end of it/);
  assert.equal(red.seen.closed, 1);
  const green = scene(0);
  assert.equal(await green.run(), true);
  assert.deepEqual(green.seen.reports, []);
  assert.match(green.seen.resolved, /Rodada noturna/);
  assert.equal(red.seen.resolved, undefined);
  assert.equal(green.seen.closed, 1);
  assert.equal(green.seen.ownInfra, true);
});

// fails if: a red night leaves a green status, or a green one leaves none: a promotion to main is checked against it
test("the night's result is the status of its commit", async () => {
  const red = scene(1);
  await red.run();
  assert.deepEqual(red.seen.statuses, [
    ["abc", "pending"],
    ["abc", "failure"],
  ]);
  const green = scene(0);
  await green.run();
  assert.deepEqual(green.seen.statuses.at(-1), ["abc", "success"]);
});

// fails if: a red step hides what the rest of the suite would have found: no merge waits for this run
test("a red night still runs the rest of the suite", async () => {
  const ran = [];
  await runNightly({
    sha: "abc",
    plan: () => [
      { name: "test", command: ["test"] },
      { name: "e2e", command: ["e2e"] },
    ],
    settler: () => async () => ({ passed: false, notes: [] }),
    report: () => undefined,
    resolve: () => assert.fail("a red night resolves nothing"),
    status: () => undefined,
    log: () => undefined,
    prepare: async () => ({
      dir: "/ci",
      exec: async ({ name }) => {
        ran.push(name);
        return { code: 1, output: "" };
      },
      close: async () => undefined,
    }),
  });
  assert.deepEqual(ran, ["test", "e2e"]);
});

// fails if: terminal colors or a fence in the output break the issue's formatting, or a long log floods it
test("the issue carries the end of the output, clean", () => {
  const tail = `${Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n")}\n\u001b[31mred\u001b[0m\n\`\`\`fence`;
  const body = issueBody({ sha: "abc", failed: ["e2e"], lines: ["FAIL e2e"], tail, logPath: "/l" });
  assert.ok(!body.includes("\u001b"));
  assert.doesNotMatch(body, /line 10\n/);
  assert.match(body, /line 99\nred\n'''fence/);
});

// fails if: the timer stops firing nightly, or the service loses the lock that keeps it off a pull request's run
test("the timer and the script keep their promises", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("./systemd/agora-ci-nightly.timer"), /OnCalendar=\*-\*-\* 03:00/);
  assert.match(read("./systemd/agora-ci-nightly.service"), /ExecStart=.*scripts\/ci-nightly\.sh/);
  assert.match(read("./ci-nightly.sh"), /ci-lock\.sh/);
});

const SURVIVOR = {
  since: "0ld",
  head: "abc",
  survivors: [
    {
      status: "Survived",
      file: "apps/api/src/rule.ts",
      line: 12,
      mutator: "ConditionalExpression",
      commit: "c0ffee1234",
      pr: 42,
    },
  ],
  unproven: [],
};

// fails if: a survivor of the night is not reported with its file, line and pull request, or the issue is not the one
// kept for survivors (#1013, ADR-0114)
test("a night with a survivor opens the survivors issue with the file, the line and the pull request", async () => {
  const night = scene(1, SURVIVOR);
  assert.equal(await night.run(), false);
  const survivors = night.seen.reports.find(({ title }) => title === MUTATION_ISSUE);
  assert.ok(survivors, JSON.stringify(night.seen.reports));
  assert.match(survivors.body, /`apps\/api\/src\/rule\.ts:12`/);
  assert.match(survivors.body, /\| #42 \|/);
  assert.match(survivors.body, /ConditionalExpression/);
  assert.match(survivors.body, /`0ld`/);
  assert.ok(!night.seen.resolvedAll.includes(MUTATION_ISSUE));
});

// fails if: a clean mutation leaves the survivors issue open, or a report of another commit (a stale file) reaches it
test("a clean mutation closes the survivors issue, and a report of another commit is ignored", async () => {
  const clean = scene(0, { since: "0ld", head: "abc", survivors: [], unproven: [] });
  assert.equal(await clean.run(), true);
  assert.ok(clean.seen.resolvedAll.includes(MUTATION_ISSUE));
  assert.ok(!clean.seen.reports.some(({ title }) => title === MUTATION_ISSUE));
  const stale = scene(1, { ...SURVIVOR, head: "other" });
  await stale.run();
  assert.ok(!stale.seen.reports.some(({ title }) => title === MUTATION_ISSUE));
  assert.ok(!stale.seen.resolvedAll.includes(MUTATION_ISSUE));
});

// fails if: a file the run could not judge, or a line with no pull request, vanishes from the issue
test("the survivors issue lists the files with no proof and the lines with no pull request", () => {
  const body = mutationIssueBody({
    ...SURVIVOR,
    survivors: [{ ...SURVIVOR.survivors[0], status: "NoCoverage", pr: undefined }],
    unproven: [{ file: "packages/domain/src/x.ts", code: 2, reason: "mutation: time budget exceeded" }],
  });
  assert.match(body, /NoCoverage/);
  assert.match(body, /commit `c0ffee1`/);
  assert.match(body, /`packages\/domain\/src\/x\.ts`.*exit 2.*time budget exceeded/);
});

// fails if: the night mutates from a red run, or takes a commit when no night was green
test("the mutation starts from the last green night", () => {
  const history = [
    "2026-11-05T03:00:00Z\t2026-11-05T04:00:00Z\taaa\tgreen",
    "2026-11-06T03:00:00Z\t2026-11-06T04:00:00Z\tbbb\tgreen",
    "2026-11-07T03:00:00Z\t2026-11-07T04:00:00Z\tccc\tred",
    "",
  ].join("\n");
  assert.equal(lastGreen(history), "bbb");
  assert.equal(lastGreen("x\ty\tccc\tred\n"), undefined);
  assert.equal(lastGreen(""), undefined);
});
