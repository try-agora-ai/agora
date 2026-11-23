import assert from "node:assert/strict";
import test from "node:test";
import { answerWithText, createTextBrain } from "../src/text-brain.mjs";

const config = { apiKey: "test-only", textModel: "gpt-6-luna", name: "Agora Lab", context: "Pauta: custos." };
const input = [{ role: "user", content: "Quanto é 9 vezes 7?" }];

test("only a text request that is still pending after two seconds prompts a cue", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const actions = [];
  let resolveAnswer;
  const brain = createTextBrain({
    config,
    answer: async () =>
      new Promise((resolve) => {
        resolveAnswer = resolve;
      }),
    acknowledge: async (id) => actions.push(["cue", id]),
    speak: async (id) => actions.push(["answer", id]),
    report() {},
  });
  const fast = brain.reply({ id: "fast", text: "Oi?" });
  t.mock.timers.tick(1200);
  resolveAnswer("Oi!");
  await fast;
  t.mock.timers.tick(800);
  assert.deepEqual(actions, [["answer", "fast"]]);

  const slow = brain.reply({ id: "slow", text: "Compare as alternativas." });
  t.mock.timers.tick(1999);
  assert.equal(actions.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(actions.at(-1), ["cue", "slow"]);
  resolveAnswer("Alternativa A.");
  await slow;
  assert.deepEqual(actions.at(-1), ["answer", "slow"]);

  const interrupted = brain.reply({ id: "interrupted", text: "E se..." });
  brain.cancel();
  t.mock.timers.tick(2000);
  resolveAnswer("Resposta antiga.");
  await interrupted;
  assert.deepEqual(actions.at(-1), ["answer", "slow"]);
});

test("Responses receives text and the chosen model, then returns only assistant text", async () => {
  const answer = await answerWithText(config, input, {
    fetcher: async (url, request) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      assert.equal(request.headers.Authorization, "Bearer test-only");
      const body = JSON.parse(request.body);
      assert.equal(body.model, "gpt-6-luna");
      assert.deepEqual(body.reasoning, { effort: "low" });
      assert.deepEqual(body.input, input);
      assert.equal(body.store, false);
      assert.equal(body.tool_choice, "auto");
      assert.equal(body.tools[0].type, "web_search");
      assert.match(body.instructions, /Pauta: custos/);
      return Response.json({
        status: "completed",
        output: [
          { type: "reasoning" },
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "São 63." }] },
        ],
      });
    },
  });
  assert.equal(answer, "São 63.");
});

test("a completed search exposes cited URLs and keeps search metadata out of the spoken text", async () => {
  const searches = [];
  const result = await answerWithText(config, input, {
    onSearch: (citations) => searches.push(citations),
    fetcher: async () =>
      Response.json({
        status: "completed",
        output: [
          { type: "web_search_call", status: "completed" },
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "A fonte confirma. ([example.com](https://example.com/source))",
                annotations: [
                  { type: "url_citation", url: "https://example.com/source" },
                  { type: "url_citation", url: "https://example.com/source" },
                  { type: "url_citation", url: "javascript:alert(1)" },
                ],
              },
            ],
          },
        ],
      }),
  });
  assert.equal(result, "A fonte confirma.");
  assert.deepEqual(searches, [["https://example.com/source"]]);
});

test("the fast trial passes reasoning effort none to Responses", async () => {
  await answerWithText({ ...config, textEffort: "none" }, input, {
    fetcher: async (_url, request) => {
      assert.deepEqual(JSON.parse(request.body).reasoning, { effort: "none" });
      return Response.json({
        status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "São 63." }] }],
      });
    },
  });
});

test("partial text and provider error bodies do not reach the voice path", async () => {
  await assert.rejects(
    answerWithText(config, input, {
      fetcher: async () =>
        Response.json({
          status: "incomplete",
          output: [
            { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resposta parcial" }] },
          ],
        }),
    }),
    /incompleta/,
  );
  await assert.rejects(
    answerWithText(config, input, {
      fetcher: async () => new Response("provider details", { status: 429 }),
    }),
    (error) => error.status === 429 && !error.message.includes("provider details"),
  );
});
