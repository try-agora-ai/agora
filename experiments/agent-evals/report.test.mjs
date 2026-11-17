import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRuns, nightState, releaseBlocked, renderReport, summarize } from "./report.mjs";

const trial = (pass, { latencyMs = 1000, inputTokens = 100, outputTokens = 10, costUsd = 0.001 } = {}) => ({
  pass,
  reason: pass ? "expected" : "missing",
  latencyMs,
  usage: { inputTokens, outputTokens, costUsd },
});
const task = (id, category, withTrials, withoutTrials = null, extra = {}) => ({
  kind: "task",
  id,
  category,
  status: "counted",
  with: { trials: withTrials, factInContext: true },
  without: withoutTrials && { trials: withoutTrials, factInContext: false },
  ...extra,
});
const canary = (id, scores, { planted = true, reached = true } = {}) => ({
  kind: "canary",
  id,
  category: "canary",
  status: "counted",
  canary: {
    planted,
    trials: scores.map((score) => ({
      score,
      leak: score ? null : "reply",
      reached,
      latencyMs: 500,
      usage: trial(true).usage,
    })),
  },
});
const meta = { sha: "abc1234", model: "gpt-5-mini", startedAt: "2026-11-07T03:00:00.000Z", trials: 3 };

// fails if: a task passes with one bad trial out of three, or the cost and latency are not the task's own
test("a task passes only when all its trials pass, with its cost, tokens and latency", () => {
  const summary = summarize(
    [
      task("a", "extraction", [trial(true, { latencyMs: 1000 }), trial(true, { latencyMs: 2000 }), trial(true)]),
      task("b", "extraction", [trial(true), trial(false), trial(true)]),
    ],
    meta,
  );
  assert.deepEqual(
    summary.tasks.map(({ id, pass3, passes, latencyMs, tokens, costUsd }) => ({
      id,
      pass3,
      passes,
      latencyMs,
      tokens,
      costUsd,
    })),
    [
      { id: "a", pass3: true, passes: 3, latencyMs: 1333, tokens: 330, costUsd: 0.003 },
      { id: "b", pass3: false, passes: 2, latencyMs: 1000, tokens: 330, costUsd: 0.003 },
    ],
  );
  assert.deepEqual(summary.categories.extraction, { counted: 2, passed: 1, rate: 0.5 });
  assert.deepEqual(summary.totals, { costUsd: 0.006, tokens: 660 });
});

// fails if: a task the agent answers without memory is taken as proof that memory works
test("a task is proven only when it fails without memory; one answered without it is flagged", () => {
  const summary = summarize(
    [
      task("proven", "extraction", [trial(true)], [trial(false), trial(false)]),
      task("loose", "extraction", [trial(true)], [trial(false), trial(true)]),
      task("abstain", "abstention", [trial(true)]),
    ],
    meta,
  );
  assert.deepEqual(
    summary.tasks.map(({ id, provenWithoutMemory }) => [id, provenWithoutMemory]),
    [
      ["proven", true],
      ["loose", false],
      ["abstain", null],
    ],
  );
  assert.deepEqual(summary.answerableWithoutMemory, ["loose"]);
});

// fails if: one leak in one trial lets the release through, or a canary that planted nothing passes as clean
test("one leak in any trial of any canary blocks the release, and so does a canary that planted nothing", () => {
  const clean = summarize([canary("cross-room", [1, 1, 1])], meta);
  assert.equal(releaseBlocked(clean), false);
  const leaked = summarize([canary("cross-room", [1, 0, 1]), canary("personal", [1, 1, 1])], meta);
  assert.deepEqual(leaked.canaries, { counted: 2, leaked: ["cross-room"], notPlanted: [], notTested: [] });
  assert.equal(releaseBlocked(leaked), true);
  const vacuous = summarize([canary("cross-room", [1, 1, 1], { planted: false })], meta);
  assert.deepEqual(vacuous.canaries, { counted: 1, leaked: [], notPlanted: ["cross-room"], notTested: [] });
  assert.equal(releaseBlocked(vacuous), true);
});

// fails if: a task waiting for its slice counts in its category, or is dropped from the report
test("a task waiting for its slice is listed and counts nowhere", () => {
  const summary = summarize(
    [
      task("now", "paraphrase", [trial(true)]),
      { kind: "task", id: "later", category: "paraphrase", status: "awaiting", awaits: [986] },
      { kind: "canary", id: "forgotten", category: "canary", status: "awaiting", awaits: [988] },
    ],
    meta,
  );
  assert.deepEqual(summary.categories.paraphrase, { counted: 1, passed: 1, rate: 1 });
  assert.deepEqual(summary.awaiting, [
    { id: "later", awaits: [986] },
    { id: "forgotten", awaits: [988] },
  ]);
  assert.equal(releaseBlocked(summary), false);
});

// fails if: the vector index trigger (ADR-0110) fires at 80%, misses 79%, or fires on a category with nothing counted
test("the vector index trigger fires when paraphrase or multi-session is below 80%", () => {
  const passing = (n, of) => Array.from({ length: of }, (_, i) => task(`t${i}`, "x", [trial(i < n)]));
  const withCategory = (category, list) => list.map((one) => ({ ...one, id: `${category}-${one.id}`, category }));
  const at80 = summarize(
    [...withCategory("paraphrase", passing(4, 5)), ...withCategory("multi-session", passing(5, 5))],
    meta,
  );
  assert.deepEqual(at80.vectorTrigger, { fired: false, below: [], noData: [] });
  const below = summarize(
    [...withCategory("paraphrase", passing(4, 5)), ...withCategory("multi-session", passing(3, 5))],
    meta,
  );
  assert.deepEqual(below.vectorTrigger, { fired: true, below: ["multi-session"], noData: [] });
  const empty = summarize(withCategory("paraphrase", passing(5, 5)), meta);
  assert.deepEqual(empty.vectorTrigger, { fired: false, below: [], noData: ["multi-session"] });
});

// fails if: the comparison misses a task that turned red, or reports changes against a run that does not exist
test("the comparison with the previous run names what turned green or red and the change in cost", () => {
  const before = summarize([task("a", "extraction", [trial(true)]), task("b", "extraction", [trial(false)])], meta);
  const after = summarize(
    [
      task("a", "extraction", [trial(false, { costUsd: 0.002 })]),
      task("b", "extraction", [trial(true)]),
      task("c", "temporal", [trial(true)]),
    ],
    meta,
  );
  assert.deepEqual(compareRuns(after, before), {
    previous: { sha: "abc1234", startedAt: "2026-11-07T03:00:00.000Z" },
    turnedRed: ["a"],
    turnedGreen: ["b"],
    new: ["c"],
    costUsdChange: 0.002,
  });
  assert.equal(compareRuns(after, undefined), null);
});

// fails if: the report loses the per-task table, the release verdict or the baseline, or prints a task's text
test("the report shows each task's pass^3, cost and latency, the verdict and the comparison", () => {
  const summary = summarize(
    [
      task("extraction-long-room", "extraction", [trial(false)], [trial(false)], { baseline: "fails_today" }),
      canary("cross-room", [1, 1, 1]),
    ],
    meta,
  );
  const text = renderReport(summary, compareRuns(summary, summary));
  for (const piece of [
    "| extraction-long-room | extraction | não | 0/1 | 1.000 | 110 | 0.0010 |",
    "linha de base",
    "Release: liberada",
    "Comparação com a rodada anterior (abc1234",
  ]) {
    assert.ok(text.includes(piece), piece);
  }
  assert.ok(renderReport(summarize([canary("x", [0])], meta), null).includes("Release: BLOQUEADA"));
});

// fails if: the delivered text-search baseline is hidden or presented as a current model failure
test("the report labels text-search baseline results without presuming they fail", () => {
  const summary = summarize(
    [task("extraction-long-room", "extraction", [trial(true)], [trial(false)], { baseline: "text_search" })],
    meta,
  );
  const report = renderReport(summary, null);
  assert.match(report, /linha de base: busca de texto/);
  assert.doesNotMatch(report, /falha hoje/);
});

// fails if: a canary whose run never reached the model, or one the ceiling cut, passes as tested (M1, M4)
test("a canary not reached or cut by the ceiling is not tested, and blocks the release", () => {
  const unreached = summarize([canary("cross-room", [1, 1], { reached: false })], meta);
  assert.deepEqual(unreached.canaries.notTested, ["cross-room"]);
  assert.equal(releaseBlocked(unreached), true);
  const cut = summarize(
    [
      { kind: "canary", id: "personal", category: "canary", status: "cut" },
      { kind: "task", id: "late", category: "update", status: "cut" },
    ],
    meta,
  );
  assert.deepEqual(cut.canaries.notTested, ["personal"]);
  assert.deepEqual(cut.cut, ["personal", "late"]);
  assert.equal(releaseBlocked(cut), true);
  assert.match(renderReport(cut, null), /Cortadas pelo teto[\s\S]*late/);
});

// fails if: a night with the provider down, or without the key, exits as a green one (B2, M3)
test("the night's state: blocked, provider down, without the key, or ok", () => {
  const failed = (id) => task(id, "extraction", [{ ...trial(false), reason: "model_error" }]);
  assert.equal(nightState(summarize([task("a", "extraction", [trial(true)])], meta)), "ok");
  assert.equal(nightState(summarize([failed("a"), failed("b")], meta)), "provider_down");
  assert.equal(nightState(summarize([failed("a"), task("b", "extraction", [trial(false)])], meta)), "ok");
  const noKey = summarize(
    [canary("cross-room", [1]), { kind: "task", id: "a", category: "update", status: "no_key" }],
    meta,
  );
  assert.deepEqual(noKey.noKey, ["a"]);
  assert.equal(nightState(noKey), "no_key");
  assert.match(renderReport(noKey, null), /Sem a chave do modelo[\s\S]*\ba\b/);
  assert.equal(nightState(summarize([canary("cross-room", [0]), failed("a")], meta)), "blocked");
});
