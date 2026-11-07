import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { issueBody, nightlyPlan, runNightly } from "./ci-nightly.mjs";

const scene = (code) => {
  const seen = { reports: [], closed: 0, statuses: [] };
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
        },
        status: (sha, state) => seen.statuses.push([sha, state]),
        log: () => undefined,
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

// fails if: the memory evals of #985 leave the night, or run before the suite and take its time and infrastructure first
test("the night ends with the memory evals, after the whole suite", () => {
  const plan = nightlyPlan(new URL("../", import.meta.url).pathname);
  assert.deepEqual(plan.at(-1), { name: "evals:memory", command: ["bun", "run", "evals:memory"] });
  assert.equal(plan.filter(({ name }) => name === "evals:memory").length, 1);
  assert.ok(plan.some(({ name }) => name === "e2e"));
});
