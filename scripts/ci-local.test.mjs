import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { closeIssue, openOrUpdateIssue, requireLock, runPipeline, runPr, stepEnv, waitForQuiet } from "./ci-local.mjs";
import { failedJourneys, parseQuarantine, settleE2eFailure } from "./ci-quarantine.mjs";
import { writeReceipt } from "./mutation-receipt.mjs";

const step = (name, transient) => ({ name, command: [name], transient });
const pipeline = (steps, results, settleE2e = async () => ({ passed: false, notes: [] })) => {
  const ran = [];
  return runPipeline(steps, {
    exec: async ({ name }) => {
      ran.push(name);
      const next = results[name]?.shift();
      return next ?? { code: 0, output: "" };
    },
    quiet: async () => undefined,
    settleE2e,
  }).then((result) => ({ ...result, ran }));
};

// fails if: the heavy steps run after a red one, or a red step is reported green
test("the pipeline stops at the first red step and names it", async () => {
  const { failed, ran, lines } = await pipeline([step("lint"), step("images"), step("e2e")], {
    lint: [{ code: 1, output: "boom" }],
  });
  assert.deepEqual(failed, ["lint"]);
  assert.deepEqual(ran, ["lint"]);
  assert.ok(lines.includes("skip images") && lines.includes("skip e2e"));
});

const LOAD = { again: /Test timed out/, real: /AssertionError/ };

// fails if: a timeout on a loaded machine turns the run red, or an assertion failure gets a second chance
test("only a step that just timed out runs again", async () => {
  const flaky = await pipeline([step("test", LOAD)], { test: [{ code: 1, output: "Test timed out" }] });
  assert.deepEqual(flaky.failed, []);
  assert.deepEqual(flaky.ran, ["test", "test"]);
  const real = await pipeline([step("test", LOAD)], { test: [{ code: 1, output: "Test timed out\nAssertionError" }] });
  assert.deepEqual(real.failed, ["test"]);
  assert.deepEqual(real.ran, ["test"]);
  const none = await pipeline([step("audit")], { audit: [{ code: 1, output: "Test timed out" }] });
  assert.deepEqual(none.ran, ["audit"]);
  const twice = await pipeline([step("test", LOAD)], {
    test: [
      { code: 1, output: "Test timed out" },
      { code: 1, output: "Test timed out" },
    ],
  });
  assert.deepEqual(twice.failed, ["test"]);
});

// fails if: the e2e settlement cannot turn a quarantined failure green, or reaches other steps
test("the e2e settlement decides only the e2e step", async () => {
  const settled = async () => ({ passed: true, notes: ["QUARANTINED x"] });
  const green = await pipeline([step("e2e")], { e2e: [{ code: 1, output: "" }] }, settled);
  assert.deepEqual(green.failed, []);
  assert.ok(green.lines.includes("QUARANTINED x"));
  const other = await pipeline([step("build")], { build: [{ code: 1, output: "" }] }, settled);
  assert.deepEqual(other.failed, ["build"]);
});

const fakeRun = ({
  pipelineCode = 0,
  upToDate = true,
  baseRefName = "development",
  prepareFails = false,
  files = ["docs/a.md"],
  realPlan = false,
  dir = "/ci",
  planned = [{ name: "lint", command: ["lint"] }],
  base = "base1",
} = {}) => {
  const statuses = [];
  const seen = {};
  let closed = 0;
  return {
    statuses,
    seen,
    closed: () => closed,
    deps: {
      github: {
        read: () => ({ headRefName: "fix/1-x", headRefOid: "abc123", baseRefName, body: "the body" }),
        status: (sha, state, description) => statuses.push({ sha, state, description }),
      },
      repository: {
        fetch: () => undefined,
        isUpToDate: () => upToDate,
        changedFiles: () => files,
        mergeBase: () => base,
      },
      plan: realPlan ? undefined : () => planned,
      settler: () => async () => ({ passed: false, notes: [] }),
      prepare: async ({ ownInfra }) => {
        seen.ownInfra = ownInfra;
        if (prepareFails) throw new Error("no infrastructure");
        return {
          dir,
          exec: async ({ name, command }) => {
            seen.steps = [...(seen.steps ?? []), name];
            seen.commands = { ...seen.commands, [name]: command };
            if (name === "pr-format") seen.body = readFileSync(command[3], "utf8");
            return { code: name === "lint" ? pipelineCode : 0, output: "" };
          },
          note: (text) => {
            seen.notes = [...(seen.notes ?? []), text];
          },
          close: async () => {
            closed += 1;
          },
        };
      },
    },
  };
};
const withState = async (t, body) => {
  const dir = mkdtempSync(join(tmpdir(), "ci-local-"));
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(() => {
    process.env.XDG_STATE_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  await body();
};

// fails if: the status does not say the truth on the exact commit, in the context the merge guard reads
test("runPr posts pending and then success or failure on the head commit", async (t) => {
  await withState(t, async () => {
    const green = fakeRun();
    assert.equal((await runPr(1, green.deps)).ok, true);
    assert.deepEqual(
      green.statuses.map(({ state }) => state),
      ["pending", "success"],
    );
    assert.ok(green.statuses.every(({ sha }) => sha === "abc123"));
    assert.deepEqual(green.seen.steps, ["lint", "pr-format"]);
    assert.equal(green.seen.body, "the body");
    assert.equal(green.closed(), 1);
    const red = fakeRun({ pipelineCode: 1 });
    assert.equal((await runPr(1, red.deps)).ok, false);
    assert.deepEqual(
      red.statuses.map(({ state }) => state),
      ["pending", "failure"],
    );
    assert.match(red.statuses[1].description, /lint/);
    assert.equal(red.closed(), 1);
  });
});

const MUTATION_PLAN = [
  { name: "lint", command: ["lint"] },
  { name: "test:mutation:changed", command: ["bun", "run", "test:mutation:changed"] },
];
const GREEN_RECEIPT = {
  sha: "abc123",
  clean: true,
  base: "base1",
  exit: 0,
  counts: { Killed: 12 },
  startedAt: "2026-11-07T10:00:00.000Z",
  finishedAt: "2026-11-07T10:06:00.000Z",
};
const receiptsIn = () => join(process.env.XDG_STATE_HOME, "agora/ci/mutation-receipts");

// fails if: the author's green run on the very commit is measured again, or the status and the log hide that it was not
test("a green receipt of the same commit, tree and base replaces only the mutation step", async (t) => {
  await withState(t, async () => {
    writeReceipt(GREEN_RECEIPT);
    const run = fakeRun({ planned: MUTATION_PLAN });
    const { ok, lines } = await runPr(1, run.deps);
    assert.equal(ok, true);
    assert.deepEqual(run.seen.steps, ["lint", "pr-format"]);
    assert.equal(run.statuses.at(-1).state, "success");
    assert.equal(run.statuses.at(-1).description, "2 steps passed locally; mutation from the author's receipt");
    assert.equal(
      lines[0],
      "note test:mutation:changed taken from the author's receipt: the run of 2026-11-07T10:06:00.000Z on abc123, exit 0",
    );
    assert.deepEqual(run.seen.notes, [lines[0]]);
  });
});

// fails if: a receipt of another commit, of a dirty tree, of another base or of a red run spares the mutation
test("any other receipt runs the mutation and says why", async (t) => {
  const cases = [
    ["a receipt of another commit", { ...GREEN_RECEIPT, sha: "def456" }, "no receipt for abc123"],
    [
      "a receipt whose content names another commit",
      { ...GREEN_RECEIPT, sha: "def456", copyTo: "abc123" },
      "the receipt is for def456, not abc123",
    ],
    ["a dirty tree", { ...GREEN_RECEIPT, clean: false }, "the receipt's tree had uncommitted changes"],
    [
      "a receipt that does not say the tree was clean",
      { ...GREEN_RECEIPT, clean: undefined },
      "the receipt's tree had uncommitted changes",
    ],
    ["another base", { ...GREEN_RECEIPT, base: "older" }, "the receipt's base older is not base1"],
    ["a red run", { ...GREEN_RECEIPT, exit: 1 }, "the receipt's run exited 1"],
    ["an interrupted run", { ...GREEN_RECEIPT, exit: 143 }, "the receipt's run exited 143"],
  ];
  for (const [what, { copyTo, ...receipt }, reason] of cases) {
    await withState(t, async () => {
      writeReceipt(receipt);
      if (copyTo) {
        writeFileSync(
          join(receiptsIn(), `${copyTo}.json`),
          readFileSync(join(receiptsIn(), `${receipt.sha}.json`), "utf8"),
        );
      }
      const run = fakeRun({ planned: MUTATION_PLAN });
      const { lines } = await runPr(1, run.deps);
      assert.deepEqual(run.seen.steps, ["lint", "pr-format", "test:mutation:changed"], what);
      assert.equal(run.statuses.at(-1).description, "3 steps passed locally", what);
      assert.equal(lines[0], `note test:mutation:changed runs here: ${reason}`, what);
    });
  }
});

// fails if: a receipt that cannot be read stops the run instead of running the mutation
test("a broken receipt runs the mutation", async (t) => {
  await withState(t, async () => {
    mkdirSync(receiptsIn(), { recursive: true });
    writeFileSync(join(receiptsIn(), "abc123.json"), "{ not json");
    const run = fakeRun({ planned: MUTATION_PLAN });
    assert.equal((await runPr(1, run.deps)).ok, true);
    assert.deepEqual(run.seen.steps, ["lint", "pr-format", "test:mutation:changed"]);
  });
});

// fails if: a run that could not judge the code stays pending, or reads as green
test("a run that could not start ends as error", async (t) => {
  await withState(t, async () => {
    const broken = fakeRun({ prepareFails: true });
    await assert.rejects(runPr(1, broken.deps), /no infrastructure/);
    assert.deepEqual(
      broken.statuses.map(({ state }) => state),
      ["pending", "error"],
    );
  });
});

// fails if: a branch behind development goes green without its merge: the breaks between pull requests of 2026-10-31
test("a branch behind development fails without running", async (t) => {
  await withState(t, async () => {
    const behind = fakeRun({ upToDate: false });
    assert.equal((await runPr(1, behind.deps)).ok, false);
    assert.deepEqual(
      behind.statuses.map(({ state }) => state),
      ["failure"],
    );
    assert.equal(behind.seen.steps, undefined);
  });
});

// fails if: a promotion gets a green status from a check that does not fit it
test("a pull request into another base is refused with no status", async (t) => {
  await withState(t, async () => {
    const promotion = fakeRun({ baseRefName: "main" });
    await assert.rejects(runPr(1, promotion.deps), /goes to main/);
    assert.deepEqual(promotion.statuses, []);
  });
});

// fails if: a compose change runs on the shared infrastructure, or any other diff brings up its own
test("only a compose diff asks for its own infrastructure", async (t) => {
  await withState(t, async () => {
    const compose = fakeRun({ files: ["compose.yaml"] });
    await runPr(1, compose.deps);
    assert.equal(compose.seen.ownInfra, true);
    const other = fakeRun({ files: ["apps/web/src/App.tsx"] });
    await runPr(1, other.deps);
    assert.equal(other.seen.ownInfra, false);
  });
});

// fails if: workspace tests are planned from the caller's checkout, or PRs still execute e2e (#842, ADR-0092)
test("the plan comes from the pull request's tree, not the caller's", async (t) => {
  await withState(t, async () => {
    const tree = mkdtempSync(join(tmpdir(), "ci-pr-tree-"));
    t.after(() => rmSync(tree, { recursive: true, force: true }));
    writeFileSync(join(tree, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/*"] } }));
    mkdirSync(join(tree, "e2e"));
    writeFileSync(join(tree, "e2e/spec-map.json"), JSON.stringify({ smoke: [], areas: [] }));
    writeFileSync(join(tree, "e2e/only-in-the-pr.spec.ts"), "");
    mkdirSync(join(tree, "apps/pr-only"), { recursive: true });
    writeFileSync(
      join(tree, "apps/pr-only/package.json"),
      JSON.stringify({ name: "@agora/pr-only", scripts: { test: "test" } }),
    );
    const added = fakeRun({
      realPlan: true,
      dir: tree,
      files: ["apps/pr-only/src/index.ts", "e2e/only-in-the-pr.spec.ts"],
    });
    await runPr(1, added.deps);
    assert.ok(added.seen.steps.includes("test apps/pr-only"), `${added.seen.steps}`);
    assert.deepEqual(added.seen.commands["test apps/pr-only"], ["bun", "run", "--filter", "@agora/pr-only", "test"]);
    assert.ok(!added.seen.steps.includes("e2e"), `${added.seen.steps}`);
    // room-viva.spec.ts is in this repository, the caller here, and not in the pull request's tree.
    const deleted = fakeRun({ realPlan: true, dir: tree, files: ["e2e/room-viva.spec.ts"] });
    await runPr(1, deleted.deps);
    assert.ok(!deleted.seen.steps.includes("e2e"), `${deleted.seen.steps}`);
  });
});

// fails if: the steps inherit the ports and compose project of the worktree that called the script
test("a step sees the CI checkout's .env, not the caller's", () => {
  const env = stepEnv(
    { PATH: "/bin", PORT: "3001", COMPOSE_PROJECT_NAME: "agora-wt-author", ONLY_CALLER: "1" },
    "PORT=3001\nCOMPOSE_PROJECT_NAME=agora-wt-author\nONLY_CALLER=1\n",
    "PORT=3099\n",
  );
  assert.deepEqual(env, { PATH: "/bin", PORT: "3099" });
});

// fails if: a second run shares the CI checkout with the one in progress
test("the scripts refuse to run without the lock", () => {
  assert.throws(() => requireLock({}), /CI lock/);
  requireLock({ AGORA_CI_LOCKED: "1" });
});

// fails if: the wait gives up early while the machine is loaded, or waits on a quiet one
test("waiting for quiet stops when the load drops", async () => {
  const loads = [12, 9, 3];
  let reads = 0;
  await waitForQuiet(() => loads[reads++], 0);
  assert.equal(reads, 3);
});

// fails if: steps of a phase do not overlap, go past the limit, or a phase starts before the one before it ended
test("a phase runs side by side, within its limit, and the next one waits", async () => {
  let running = 0;
  let most = 0;
  const order = [];
  await runPipeline(
    [
      { name: "a", command: [], phase: "checks" },
      { name: "b", command: [], phase: "checks" },
      { name: "c", command: [], phase: "checks" },
      { name: "alone", command: [] },
    ],
    {
      limit: (phase) => (phase ? 2 : 1),
      quiet: async () => undefined,
      settleE2e: async () => ({ passed: false, notes: [] }),
      exec: async ({ name }) => {
        order.push(name);
        running += 1;
        most = Math.max(most, running);
        await new Promise((done) => setTimeout(done, 5));
        running -= 1;
        return { code: 0, output: "" };
      },
    },
  );
  assert.equal(most, 2);
  assert.equal(order.at(-1), "alone");
});

// fails if: a red phase lets the next phase start, which is the part that costs minutes
test("a red step skips the later phases but lets its own finish", async () => {
  const ran = [];
  const { failed, lines } = await runPipeline(
    [
      { name: "a", command: [], phase: "checks" },
      { name: "b", command: [], phase: "checks" },
      { name: "e2e", command: [] },
    ],
    {
      limit: () => 2,
      quiet: async () => undefined,
      settleE2e: async () => ({ passed: false, notes: [] }),
      exec: async ({ name }) => {
        ran.push(name);
        return { code: name === "a" ? 1 : 0, output: "" };
      },
    },
  );
  assert.deepEqual(failed, ["a"]);
  assert.deepEqual(ran, ["a", "b"]);
  assert.ok(lines.includes("skip e2e"));
});

// fails if: the issue stays open after a green night, and every later publication warns of a base that is fine
test("closing finds the exact title and does nothing without it", () => {
  const calls = [];
  const gh = (existing) => (_command, args) => {
    calls.push(args);
    return args[1] === "list" ? JSON.stringify(existing) : "";
  };
  closeIssue("Rodada", "passou", gh([{ number: 9, title: "Rodada noturna" }]));
  assert.equal(calls.at(-1)[1], "list");
  closeIssue("Rodada", "passou", gh([{ number: 9, title: "Rodada" }]));
  assert.deepEqual(calls.at(-1).slice(0, 3), ["issue", "close", "9"]);
});

// fails if: a second failure opens a second issue, or a similar title takes the comment
test("an issue is opened once and then updated", () => {
  const calls = [];
  const gh = (existing) => (_command, args) => {
    calls.push(args);
    return args[1] === "list" ? JSON.stringify(existing) : "https://x/1";
  };
  openOrUpdateIssue("Rodada", "corpo", gh([{ number: 9, title: "Rodada noturna" }]));
  assert.equal(calls.at(-1)[1], "create");
  openOrUpdateIssue("Rodada", "corpo", gh([{ number: 9, title: "Rodada" }]));
  assert.deepEqual(calls.at(-1).slice(0, 3), ["issue", "comment", "9"]);
});

const OUTPUT = `
  1) e2e/tools-and-agents.spec.ts:100:1 › the six steps demo › 5. Ana and Bruno request Atlas 
  2) e2e/room.spec.ts:7:1 › a room opens 
`;
const settle = (t, overrides) => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ledger-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const told = [];
  let reruns = 0;
  return {
    told,
    reruns: () => reruns,
    ledger: join(dir, "ledger.txt"),
    run(options = {}) {
      return settleE2eFailure({
        output: OUTPUT,
        quarantine: [],
        ledger: this.ledger,
        label: "pr1",
        rerun: async () => {
          reruns += 1;
          return { code: options.rerunCode ?? 0 };
        },
        quiet: async () => undefined,
        unstable: (key, runs) => told.push([key, runs]),
        ...overrides,
        ...options,
      });
    },
  };
};
const BOTH = ["e2e/room.spec.ts › a room opens", "e2e/tools-and-agents.spec.ts › the six steps demo"];

// fails if: a journey moved by an edit leaves the quarantine, as lines did
test("failed journeys are named by spec and title, without the line or the step", () => {
  assert.deepEqual(failedJourneys(OUTPUT), BOTH);
  assert.deepEqual(failedJourneys("no failure here"), []);
});

// fails if: the versioned list stops being read, a comment becomes part of a key, or a line enters without its issue
test("the versioned quarantine reads with notes and comments, and every line cites an issue", () => {
  const text = readFileSync(new URL("../e2e/quarantine.txt", import.meta.url), "utf8");
  for (const key of parseQuarantine(text)) assert.match(key, /^e2e\/\S+\.spec\.ts › \S.*\S$/);
  for (const line of text.split("\n").filter((each) => each && !each.startsWith("#"))) {
    assert.match(line, / # #\d+$/);
  }
  assert.deepEqual(parseQuarantine("# note\n\ne2e/a.spec.ts › t # #590\n"), ["e2e/a.spec.ts › t"]);
});

// fails if: a quarantine passes a failure that repeats: it hid a real break of tools-and-agents
test("a failure that repeats is red, on the list or not", async (t) => {
  for (const quarantine of [BOTH, [BOTH[0]], []]) {
    const repeated = settle(t, { quarantine });
    assert.equal((await repeated.run({ rerunCode: 1 })).passed, false);
    assert.equal(repeated.reruns(), 1);
  }
});

// fails if: a failure with no journey named (the stack did not start) passes through the quarantine
test("a failure that names no journey stays red", async (t) => {
  const setup = settle(t, { output: "globalSetup failed" });
  assert.equal((await setup.run()).passed, false);
  assert.equal(setup.reruns(), 0);
});

// fails if: instability blocks a pull request, goes unrecorded, or does not ask for its issue from the second one on
test("instability passes, is recorded, and asks for an issue from the second time", async (t) => {
  const flaky = settle(t);
  const first = await flaky.run();
  assert.equal(first.passed, true);
  assert.match(first.notes[0], /FLAKY/);
  assert.deepEqual(flaky.told, []);
  await flaky.run();
  assert.deepEqual(
    flaky.told,
    BOTH.map((key) => [key, 2]),
  );
  await flaky.run();
  assert.equal(flaky.reruns(), 3, "the ledger never waives the retry");
  assert.deepEqual(
    flaky.told.slice(2),
    BOTH.map((key) => [key, 3]),
  );
  assert.equal(readFileSync(flaky.ledger, "utf8").trim().split("\n").length, 6);
});

// fails if: a journey that already has its issue keeps reporting, or the list waives its retry
test("a journey on the list retries like any other and reports nothing", async (t) => {
  const known = settle(t, { quarantine: BOTH });
  await known.run();
  await known.run();
  assert.equal(known.reruns(), 2);
  assert.deepEqual(known.told, []);
});
