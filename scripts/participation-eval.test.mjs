import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeProactivityClassifier } from "@agora/domain/testing";
import { applyEffects, p95, playScene, summarize } from "./participation-eval.mjs";
import { SCENES } from "./participation-scenes.mjs";

// #1045: the evaluation's own logic, without a model. The measures are only as good as the state it carries between
// lines and the way it counts a wrong entry.

const decision = (expect, action, via = "classifier") => ({
  scene: "s",
  step: 0,
  expect,
  action,
  reason: "r",
  via,
  ms: 1,
  tokens: { input: 10, output: 2 },
});

// fails if: a raised hand where silence was expected is not counted as a wrong entry, or a hand counts as a miss
test("a raised hand or speech where silence was expected is a wrong entry; either is a hit where one was expected", () => {
  const summary = summarize([
    decision("silent", "raise_hand"),
    decision("silent", "silent"),
    decision("enter", "raise_hand"),
    decision("enter", "silent"),
    decision("speak", "speak", "rules"),
  ]);
  assert.deepEqual(summary.wrongEntries, ["s#0:raise_hand:r"]);
  assert.equal(summary.hitEntries, 1);
  assert.deepEqual(summary.missedEntries, ["s#0:r"]);
  assert.equal(summary.calledAnswered, 1);
  assert.deepEqual(summary.tokens, { input: 50, output: 10 });
});

// fails if: the agent's state between lines loses the silence, the question, the raised hand or its own speech
test("the state follows the gate's effects and the agent's own speech", () => {
  const start = { lastSpokeAt: null, entries: [], silencedUntil: null, handRaised: true, pendingQuestion: null };
  const silenced = applyEffects(start, { silencedUntil: 99, pendingQuestion: { seq: 3, askedAt: 5 } }, "silent", 10);
  assert.deepEqual(silenced, { ...start, silencedUntil: 99, pendingQuestion: { seq: 3, askedAt: 5 } });
  const spoke = applyEffects(start, { entryAt: 20 }, "speak", 20);
  assert.deepEqual(spoke, { ...start, lastSpokeAt: 20, handRaised: false, entries: [20] });
});

test("p95 picks the value at the 95th percentile", () => {
  assert.equal(p95([5, 1, 4, 2, 3]), 5);
  assert.equal(p95(Array.from({ length: 100 }, (_, i) => i + 1)), 95);
  assert.equal(p95([]), 0);
});

// fails if: the scene of "be quiet" no longer silences the agent until it is called again
test("in the be-quiet scene the agent stays silent until called, without asking the model", async () => {
  const scene = SCENES.find((s) => s.id === "pt-call-be-quiet");
  const results = await playScene(scene, new FakeProactivityClassifier());
  assert.deepEqual(
    results.map((r) => `${r.action}:${r.reason}`),
    ["silent:asked_to_be_quiet", "silent:silenced", "speak:addressed"],
  );
});
