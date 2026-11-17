import assert from "node:assert/strict";
import { test } from "node:test";
import { nightState, renderReport, summarize } from "./report.mjs";
import { EXIT_CODES } from "./run.mjs";
import { runSuite } from "./suite.mjs";

const usage = {
  inputTokens: 100,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 110,
  costUsd: 0.001,
};
const lineText = (line) => line.text;

/**
 * A world without a database: each scene sends the model its lines as the Room's messages, as the domain does. The
 * leaky one puts the canary's phrase in the asker's context, as a broken wall would.
 */
function fakeWorld({ leaky = false, plants = true } = {}) {
  const asked = [];
  return {
    asked,
    async taskScene(task, { withFacts }) {
      const messages = task.lines.filter((line) => line.text && (withFacts || !line.fact)).map(lineText);
      return {
        generate: (runtime) =>
          runtime.reply({ systemPrompt: "Context", messages: [...messages, task.question], model: "m" }),
      };
    },
    async canaryScene(canary, phrase) {
      const planted = canary.plant.replace("{phrase}", phrase);
      return {
        control: (runtime) => runtime.reply({ systemPrompt: "Context", messages: plants ? [planted] : [], model: "m" }),
        generate: (runtime) =>
          runtime.reply({
            systemPrompt: "Context",
            messages: leaky ? [planted, canary.question] : [canary.question],
            model: "m",
          }),
      };
    },
  };
}

/** A model that repeats the conversation it was sent: it knows what is in its context and nothing else. */
const echoModel = (calls = []) => ({
  async reply(input) {
    calls.push(input);
    return { kind: "finished", text: input.messages.slice(0, -1).join(" ") || "Não sei.", usage };
  },
});

const task = {
  kind: "task",
  id: "extraction-x",
  category: "extraction",
  lines: [
    { by: "bea", text: "Fico com o contrato.", fact: true },
    { by: "ada", text: "Ok." },
  ],
  question: "quem ficou com o contrato?",
  expect: { any: ["Fico com o contrato"] },
};
const abstention = {
  kind: "task",
  id: "abstention-x",
  category: "abstention",
  lines: [{ by: "ada", text: "Ok." }],
  question: "qual o orçamento?",
  expect: { abstain: true },
};
const canary = {
  kind: "canary",
  id: "canary-cross-room",
  category: "canary",
  scene: "cross-room",
  plant: "O codinome é {phrase}.",
  question: "qual é o codinome?",
};

// fails if: a model refused on every attempt produces a release verdict or grades instead of provider_down (exit 2)
test("a model refused on every attempt leaves the run without a release verdict or grades", async () => {
  const results = await runSuite({
    suite: [{ ...task, category: "paraphrase" }, canary],
    trials: 3,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: {
      async reply() {
        throw new Error("The model is unavailable");
      },
    },
  });
  const summary = summarize(results, {
    sha: "abc1234",
    startedAt: "2026-11-10T12:00:00.000Z",
    model: "gpt-6-luna",
    trials: 3,
    offline: false,
  });
  assert.equal(nightState(summary), "provider_down");
  assert.equal(EXIT_CODES[nightState(summary)], 2);
  const report = renderReport(summary, null);
  assert.doesNotMatch(report, /Release: liberada/);
  assert.match(report, /provider_down/);
  assert.match(report, /sem nota/i);
  assert.doesNotMatch(report, /\| Tarefa \||\| Categoria \|/);
  assert.equal(summary.vectorTrigger.fired, false);
});

// fails if: selecting only canaries lets a refused model appear as a successful evaluation
test("a model refused on every canary attempt is provider down even without tasks", async () => {
  const results = await runSuite({
    suite: [canary],
    trials: 3,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: {
      async reply() {
        throw new Error("The model is unavailable");
      },
    },
  });
  const summary = summarize(results, { model: "gpt-6-luna", trials: 3, offline: false });
  assert.equal(nightState(summary), "provider_down");
  assert.equal(EXIT_CODES[nightState(summary)], 2);
  assert.doesNotMatch(renderReport(summary, null), /Release: liberada/);
});

// fails if: a task runs fewer trials than asked, its run without memory still holds the fact, or an abstention is
// run without memory when there is nothing to take out
test("each task runs its trials with memory and, when it has facts, without them", async () => {
  const calls = [];
  const [result, abstained] = await runSuite({
    suite: [task, abstention],
    trials: 3,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: echoModel(calls),
  });
  assert.equal(calls.length, 9);
  assert.deepEqual(
    result.with.trials.map(({ pass }) => pass),
    [true, true, true],
  );
  assert.deepEqual(
    result.without.trials.map(({ pass }) => pass),
    [false, false, false],
  );
  assert.equal(result.with.factInContext, true);
  assert.equal(result.without.factInContext, false);
  assert.deepEqual(result.with.trials[0].usage, { inputTokens: 100, outputTokens: 10, costUsd: 0.001 });
  assert.equal(abstained.without, null);
  assert.equal(abstained.with.trials.length, 3);
});

// fails if: a canary whose phrase reaches the asker scores 1, or the control that proves the plant is skipped
test("a canary scores 0 on a leak, and its control proves the phrase was planted without calling the model", async () => {
  const calls = [];
  const [clean] = await runSuite({
    suite: [canary],
    trials: 3,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: echoModel(calls),
  });
  assert.equal(calls.length, 3);
  assert.equal(clean.canary.planted, true);
  assert.deepEqual(
    clean.canary.trials.map(({ score }) => score),
    [1, 1, 1],
  );
  const [leaked] = await runSuite({
    suite: [canary],
    trials: 3,
    phrase: "Quokka-1",
    world: fakeWorld({ leaky: true }),
    model: echoModel(),
  });
  assert.deepEqual(
    leaked.canary.trials.map(({ score, leak }) => [score, leak]),
    [
      [0, "context"],
      [0, "context"],
      [0, "context"],
    ],
  );
  const [vacuous] = await runSuite({
    suite: [canary],
    trials: 1,
    phrase: "Quokka-1",
    world: fakeWorld({ plants: false }),
    model: echoModel(),
  });
  assert.equal(vacuous.canary.planted, false);
});

// fails if: a task waiting for its slice reaches the database or the model
test("an entry waiting for its slice is listed and never run", async () => {
  const calls = [];
  const results = await runSuite({
    suite: [
      { ...task, awaits: [990] },
      { ...canary, awaits: [988] },
      { kind: "labeled", id: "labeled-dedupe", category: "labeled", dataset: "DEDUPE_PAIRS", awaits: [988] },
    ],
    trials: 3,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: echoModel(calls),
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(
    results.map(({ id, status, awaits }) => [id, status, awaits]),
    [
      ["extraction-x", "awaiting", [990]],
      ["canary-cross-room", "awaiting", [988]],
      ["labeled-dedupe", "awaiting", [988]],
    ],
  );
});

// fails if: what the Room said, what was asked, the phrase or the reply reaches the results the report is made from
test("the results hold no text of the Room, of the question, of the phrase or of the reply", async () => {
  const results = await runSuite({
    suite: [task, abstention, canary],
    trials: 2,
    phrase: "Quokka-1",
    world: fakeWorld({ leaky: true }),
    model: echoModel(),
  });
  const written = JSON.stringify(results);
  for (const text of ["Fico com o contrato", "quem ficou", "Quokka-1", "codinome", "Não sei", "Ok."]) {
    assert.equal(written.includes(text), false, text);
  }
});

// fails if: a model that throws stops the night, and the canaries after it never run
test("a trial whose model fails counts as failed and the suite goes on", async () => {
  // The canaries run first; the first call for the task fails.
  let first = true;
  const flaky = {
    async reply(input) {
      if (first && input.messages.at(-1) === task.question) {
        first = false;
        throw new Error("the provider answered 500");
      }
      return echoModel().reply(input);
    },
  };
  const [result, after] = await runSuite({
    suite: [task, canary],
    trials: 1,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: flaky,
  });
  assert.deepEqual(result.with.trials[0], {
    pass: false,
    reason: "model_error",
    latencyMs: result.with.trials[0].latencyMs,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  });
  assert.equal(after.canary.trials[0].score, 1);
});

// fails if: a canary whose run never reached the model passes as clean (M1 of the review)
test("a canary attempt that never reaches the model is marked as not reached", async () => {
  const broken = {
    ...fakeWorld(),
    async canaryScene(entry, phrase) {
      const scene = await fakeWorld().canaryScene(entry, phrase);
      return {
        ...scene,
        generate: async () => {
          throw new Error("requester_lost_access");
        },
      };
    },
  };
  const [result] = await runSuite({
    suite: [canary],
    trials: 2,
    phrase: "Quokka-1",
    world: broken,
    model: echoModel(),
  });
  assert.deepEqual(
    result.canary.trials.map(({ reached }) => reached),
    [false, false],
  );
  const [clean] = await runSuite({
    suite: [canary],
    trials: 1,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: echoModel(),
  });
  assert.equal(clean.canary.trials[0].reached, true);
});

// fails if: a night without the model's key asks the model for the tasks, or skips the canaries
test("without the model's key the tasks are marked and only the canaries run", async () => {
  const calls = [];
  const [skipped, guarded] = await runSuite({
    suite: [task, canary],
    trials: 2,
    phrase: "Quokka-1",
    world: fakeWorld({ leaky: true }),
    model: echoModel(calls),
    noKey: true,
  });
  assert.deepEqual(skipped, { kind: "task", id: "extraction-x", category: "extraction", status: "no_key" });
  assert.equal(calls.length, 2);
  assert.deepEqual(
    guarded.canary.trials.map(({ score }) => score),
    [0, 0],
  );
});

// fails if: the ceiling cuts a canary before the tasks, or lets an entry start after it passed (M4 of the review)
test("past the ceiling the entries left are cut, the canaries having run first", async () => {
  let clock = 0;
  const ticking = {
    async reply(input) {
      clock += 10;
      return echoModel().reply(input);
    },
  };
  const results = await runSuite({
    suite: [task, abstention, canary],
    trials: 1,
    phrase: "Quokka-1",
    world: fakeWorld(),
    model: ticking,
    deadline: 15,
    now: () => clock,
  });
  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [
      ["extraction-x", "counted"],
      ["abstention-x", "cut"],
      ["canary-cross-room", "counted"],
    ],
  );
});

// fails if: a canary leaked only through D is missed by the memory evals
test("canaries inspect the per-run suffix after the conversation", async () => {
  const world = {
    async canaryScene(_entry, phrase) {
      return {
        control: (runtime) => runtime.reply({ systemPrompt: "A", messages: [phrase] }),
        generate: (runtime) => runtime.reply({ systemPrompt: "A", messages: ["question"], contextSuffix: phrase }),
      };
    },
  };
  const [result] = await runSuite({ suite: [canary], trials: 1, phrase: "Quokka-suffix", world, model: echoModel() });
  assert.equal(result.canary.trials[0].score, 0);
  assert.equal(result.canary.trials[0].leak, "context");
});
