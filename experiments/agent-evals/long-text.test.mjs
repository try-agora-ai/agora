import assert from "node:assert/strict";
import { test } from "node:test";
import { gradeLongText, renderLongText, runLongText, writerAgent } from "./long-text.mjs";

const usage = { inputTokens: 10, outputTokens: 10, costUsd: 0.001 };
const words = (count) => ({ kind: "finished", text: Array.from({ length: count }, () => "palavra").join(" "), usage });

// fails if: a refusal of a few lines, or a reply that never finished, counts as a delivered text
for (const [name, asked, reply, options, expected] of [
  ["a whole text passes", 900, words(700), {}, { pass: true, reason: "whole", words: 700 }],
  ["a refusal fails", 1_200, words(40), {}, { pass: false, reason: "refused", words: 40 }],
  [
    "a first part fails where the whole was asked",
    1_200,
    words(400),
    {},
    { pass: false, reason: "first_part", words: 400 },
  ],
  [
    "a first part passes where it is allowed",
    2_000,
    words(400),
    { partOk: true },
    { pass: true, reason: "first_part", words: 400 },
  ],
  [
    "a refusal fails where a part is allowed",
    2_000,
    words(60),
    { partOk: true },
    { pass: false, reason: "refused", words: 60 },
  ],
  [
    "a reply that did not finish fails",
    900,
    { kind: "aborted", text: "x" },
    {},
    { pass: false, reason: "not_finished", words: 0 },
  ],
]) {
  test(name, () => assert.deepEqual(gradeLongText(asked, reply, options), expected));
}

test("the eval asks the Writer of the ready teams with its own instructions", () => {
  const writer = writerAgent();
  assert.equal(writer.name, "Writer");
  assert.match(writer.instructions, /^You are the writer of this team\./);
});

/** A Room without a database: what was asked and posted, in order. */
function fakeWorld(log) {
  return {
    async conversationScene(agent) {
      log.push(`scene:${agent.name}`);
      return {
        async ask(request) {
          log.push(`ask:${request.split(" ").slice(0, 3).join(" ")}`);
          return {
            generate: (runtime) => runtime.reply({ request }),
            async post(reply) {
              log.push(`post:${reply.split(" ").length}`);
            },
          };
        },
      };
    },
  };
}

// fails if: the next request is asked before the earlier reply is in the Room, or a refusal of the last request passes
test("each reply is posted before the next request, and a refusal of the last fails the trial", async () => {
  const log = [];
  const replies = [words(800), words(350), words(30)];
  const model = { reply: async () => replies.shift() };
  const results = await runLongText({ world: fakeWorld(log), model, trials: 1 });
  assert.deepEqual(log, [
    "scene:Writer",
    "ask:escreve um post",
    "post:800",
    "ask:agora escreve um",
    "post:350",
    "ask:escreve um guia",
    "post:30",
  ]);
  assert.equal(results[0].pass, false);
  assert.deepEqual(
    results[0].steps.map(({ asked, reason, pass }) => [asked, reason, pass]),
    [
      [900, "whole", true],
      [2_000, "first_part", true],
      [1_200, "refused", false],
    ],
  );
  assert.equal(renderLongText(results).split("\n").at(-1), "LONG_TEXT 0/1");
});

// fails if: a model that throws stops the trial or leaves a reply in the Room
test("a failed model is graded as not finished and posts nothing", async () => {
  const log = [];
  const model = {
    reply: async () => {
      throw new Error("down");
    },
  };
  const results = await runLongText({ world: fakeWorld(log), model, trials: 1 });
  assert.equal(log.filter((line) => line.startsWith("post:")).length, 0);
  assert.deepEqual(
    results[0].steps.map(({ reason }) => reason),
    ["not_finished", "not_finished", "not_finished"],
  );
});
