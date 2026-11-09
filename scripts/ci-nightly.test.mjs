import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  EVALS_KEY_ISSUE,
  issueBody,
  MUTATION_ISSUE,
  mutationIssueBody,
  mutationStart,
  nightlyPlan,
  runNightly,
} from "./ci-nightly.mjs";

const scene = (code, mutation, { step = "e2e", github = () => undefined, evals } = {}) => {
  const seen = { reports: [], closed: 0, statuses: [], resolvedAll: [], advanced: [], logs: [], order: [] };
  return {
    seen,
    run: () =>
      runNightly({
        sha: "abc",
        plan: () => [{ name: step, command: [step] }],
        settler: () => async () => ({ passed: false, notes: [] }),
        report: (title, body) => {
          seen.order.push("issue");
          github();
          seen.reports.push({ title, body });
        },
        resolve: (title) => {
          seen.order.push("issue");
          github();
          seen.resolved = title;
          seen.resolvedAll.push(title);
        },
        status: (sha, state) => {
          seen.order.push(`status ${state}`);
          seen.statuses.push([sha, state]);
        },
        log: (text) => seen.logs.push(text),
        mutationReport: () => mutation,
        evalsReport: () => evals,
        advance: (report) => seen.advanced.push(report),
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

// fails if: the first night mutates from an old base, with no green night and a main far behind, or a try on another
// ref seeds or reads development's baseline (ADR-0114)
test("with no baseline the night seeds it at its own commit and mutates nothing; a try never touches it", () => {
  assert.deepEqual(mutationStart({ baseline: undefined, sha: "head", tryRef: false }), {
    since: "head",
    seed: { sha: "head", proven: {} },
  });
  assert.deepEqual(mutationStart({ baseline: { sha: "base", proven: {} }, sha: "head", tryRef: false }), {
    since: "base",
  });
  assert.deepEqual(mutationStart({ baseline: { sha: "base", proven: {} }, sha: "try", tryRef: true }), {
    since: "try",
  });
});

// fails if: a night red only by survivors also files the base as red for every author, or a failed mutation run with
// no report hides behind the survivors issue
test("survivors alone do not file the base as red", async () => {
  const night = scene(1, SURVIVOR, { step: "mutation" });
  assert.equal(await night.run(), false);
  assert.deepEqual(night.seen.statuses.at(-1), ["abc", "failure"]);
  assert.ok(!night.seen.reports.some(({ title }) => /Rodada noturna/.test(title)));
  assert.ok(night.seen.reports.some(({ title }) => title === MUTATION_ISSUE));
  const crashed = scene(1, undefined, { step: "mutation" });
  await crashed.run();
  assert.ok(crashed.seen.reports.some(({ title }) => /Rodada noturna/.test(title)));
});

// fails if: the baseline moves with a report of another commit, or the night does not hand the report on
test("the night hands only its own report to the baseline", async () => {
  const own = scene(0, { ...SURVIVOR, survivors: [] });
  await own.run();
  assert.equal(own.seen.advanced.length, 1);
  const stale = scene(0, { ...SURVIVOR, head: "other" });
  await stale.run();
  assert.deepEqual(stale.seen.advanced, []);
  const unreadable = scene(0, undefined);
  await unreadable.run();
  assert.deepEqual(unreadable.seen.advanced, []);
});

// fails if: GitHub failing on the issues after a green night turns it red or stops the run (ADR-0114)
test("a GitHub failure on the issues comes after the green status and does not change it", async () => {
  const night = scene(
    0,
    { ...SURVIVOR, survivors: [] },
    {
      github: () => {
        throw new Error("gh: connection refused");
      },
    },
  );
  assert.equal(await night.run(), true);
  assert.deepEqual(night.seen.order.slice(0, 2), ["status pending", "status success"]);
  assert.deepEqual(night.seen.statuses.at(-1), ["abc", "success"]);
  assert.ok(night.seen.logs.some((line) => /could not update the issues: gh: connection refused/.test(line)));
  assert.equal(night.seen.advanced.length, 1);
});

// fails if: the memory evals of #985 leave the night, run before the suite, or take the mutation of #1013 out of it
test("the night keeps the mutation and ends with the memory evals", () => {
  const root = new URL("../", import.meta.url).pathname;
  const names = nightlyPlan(root, { mutationSince: "0ld" }).map(({ name }) => name);
  assert.ok(names.includes("mutation"));
  assert.ok(names.includes("e2e"));
  assert.equal(names.at(-1), "evals:memory");
  assert.equal(names.filter((name) => name === "evals:memory").length, 1);
  assert.ok(!nightlyPlan(root).some(({ name }) => name === "mutation"));
  assert.deepEqual(nightlyPlan(root).at(-1).command.slice(0, 4), ["bun", "run", "evals:memory", "--state-file"]);
});

// fails if: a leak or a provider down in the evals is filed as survivors, or does not turn the night red
test("an evals failure files the base as red, never as mutation survivors", async () => {
  const night = scene(1, undefined, { step: "evals:memory", evals: { head: "abc", state: "blocked", noKey: [] } });
  assert.equal(await night.run(), false);
  assert.deepEqual(night.seen.statuses.at(-1), ["abc", "failure"]);
  assert.ok(night.seen.reports.some(({ title, body }) => /Rodada noturna/.test(title) && /evals:memory/.test(body)));
  assert.ok(!night.seen.reports.some(({ title }) => title === MUTATION_ISSUE));
  assert.ok(!night.seen.resolvedAll.includes(MUTATION_ISSUE));
});

// fails if: a night with no model key blocks the promotion, or nobody is told the key is missing
test("evals without the model's key get their own issue and leave the night green", async () => {
  const night = scene(3, undefined, {
    step: "evals:memory",
    evals: { head: "abc", state: "no_key", noKey: ["update-price"] },
  });
  assert.equal(await night.run(), true);
  assert.deepEqual(night.seen.statuses.at(-1), ["abc", "success"]);
  assert.ok(night.seen.reports.some(({ title }) => title === EVALS_KEY_ISSUE));
  assert.ok(!night.seen.reports.some(({ title }) => /Rodada noturna/.test(title)));
  const keyed = scene(0, undefined, { step: "evals:memory", evals: { head: "abc", state: "ok", noKey: [] } });
  await keyed.run();
  assert.ok(keyed.seen.resolvedAll.includes(EVALS_KEY_ISSUE));
  const stale = scene(3, undefined, { step: "evals:memory", evals: { head: "other", state: "no_key", noKey: [] } });
  assert.equal(await stale.run(), false);
});
