import assert from "node:assert/strict";
import { test } from "node:test";
import { CASES } from "./turn-taking-cases.mjs";
import { mentionsDecider, playCases, scoreCase, summarize, unifiedDecider } from "./turn-taking-eval.mjs";

// #1328: the evaluation's own logic, without a model. Its numbers are only as good as the way it scores a decision
// against the key, and the set only as good as its balance.

const one = { agents: ["Atlas", "Lumi"], respond: ["Lumi"] };

// fails if: an agent answering where it should stay silent is not a false positive, or a miss is not a false negative
test("scores each agent of a case: the expected answer, a miss, an intrusion and a silence", () => {
  assert.deepEqual(scoreCase(one, ["Lumi"]), { tp: 1, fp: 0, fn: 0, tn: 1 });
  assert.deepEqual(scoreCase(one, []), { tp: 0, fp: 0, fn: 1, tn: 1 });
  assert.deepEqual(scoreCase(one, ["Atlas"]), { tp: 0, fp: 1, fn: 1, tn: 0 });
  assert.deepEqual(scoreCase({ agents: ["Atlas"] }, ["Atlas"]), { tp: 0, fp: 1, fn: 0, tn: 0 });
});

// fails if: "any one of them" counts two answers as right, or none as right
test("a case any one agent may answer is right with exactly one answer", () => {
  const anyOne = { agents: ["Atlas", "Lumi"], oneOf: ["Atlas", "Lumi"] };
  assert.deepEqual(scoreCase(anyOne, ["Lumi"]), { tp: 1, fp: 0, fn: 0, tn: 1 });
  assert.deepEqual(scoreCase(anyOne, ["Atlas", "Lumi"]), { tp: 1, fp: 1, fn: 0, tn: 0 });
  assert.deepEqual(scoreCase(anyOne, []), { tp: 0, fp: 0, fn: 1, tn: 1 });
});

// fails if: precision or recall are computed over the wrong counts, or a failed case is not listed by its id
test("summarizes precision, recall and the cases that failed, per category", () => {
  const summary = summarize([
    {
      id: "a",
      category: "to_group",
      channel: "text",
      score: { tp: 1, fp: 0, fn: 0, tn: 1 },
      via: "rules",
      ms: 1,
      tokens: { input: 0, output: 0 },
    },
    {
      id: "b",
      category: "not_thanks",
      channel: "voice",
      score: { tp: 0, fp: 1, fn: 0, tn: 0 },
      via: "judge",
      ms: 2,
      tokens: { input: 10, output: 2 },
    },
  ]);
  assert.equal(summary.precision, 0.5);
  assert.equal(summary.recall, 1);
  assert.deepEqual(summary.failed, ["b:fp"]);
  assert.deepEqual(summary.byCategory.not_thanks, { cases: 1, right: 0, tp: 0, fp: 1, fn: 0, tn: 0 });
});

// fails if: the set shrinks below the issue's 120 cases, loses its balance, or repeats an id
test("the set has at least 120 cases, half of them silent, with unique ids", () => {
  assert.ok(CASES.length >= 120);
  assert.equal(new Set(CASES.map((one) => one.id)).size, CASES.length);
  const answering = CASES.filter((one) => (one.respond?.length ?? 0) > 0 || one.oneOf !== undefined).length;
  assert.ok(Math.abs(answering - (CASES.length - answering)) <= CASES.length * 0.1);
});

// fails if: the chat before #1328 answers anything but a mention
test("the mentions-only baseline answers only an @mention", async () => {
  const results = await playCases(CASES, mentionsDecider());
  const answered = results.filter((one) => one.score.tp + one.score.fp > 0).map((one) => one.id);
  assert.deepEqual(answered, ["t-pt-mention", "t-en-mention"]);
});

// fails if: the rules alone, with a judge that never sends an agent in, let an agent into a case that wants silence
test("the rules alone never answer where the key wants silence", async () => {
  const judge = { model: "never", judge: async () => ({ agents: [], reason: "between_people" }) };
  const results = await playCases(
    CASES.filter((one) => one.category.startsWith("not_")),
    unifiedDecider(judge),
  );
  assert.deepEqual(
    results.filter((one) => one.score.fp > 0).map((one) => one.id),
    [],
  );
});

// fails if: a case of a Room in "only when called" (#1354) is played as a natural Room
test("plays a case in its Room's mode", async () => {
  const judge = { model: "eager", judge: async () => ({ agents: ["Atlas"], reason: "to_the_group" }) };
  const base = {
    id: "x",
    category: "to_group",
    channel: "text",
    people: ["Ana", "Bruno"],
    agents: ["Atlas"],
    history: [],
    line: ["Ana", "does anyone know the launch date?"],
  };
  const [natural, calledOnly] = await playCases(
    [base, { ...base, id: "y", mode: "called_only" }],
    unifiedDecider(judge),
  );
  assert.deepEqual([natural?.score.fp, calledOnly?.score.fp], [1, 0]);
});
