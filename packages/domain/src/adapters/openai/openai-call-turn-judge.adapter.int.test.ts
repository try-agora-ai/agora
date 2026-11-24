import { afterEach, expect, it } from "vitest";
import { CallTurnJudgeError } from "../../ports/call-turn-judge.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createOpenAiCallTurnJudge } from "./openai-call-turn-judge.ts";

// #1307: the judge of a call's open line (to the agents, or between people), against OpenAI's Responses API faked on
// the network.

const openais: FakeOpenAiResponses[] = [];
afterEach(async () => {
  await Promise.all(openais.splice(0).map((openai) => openai.stop()));
});

async function fakeOpenAi(...answers: Parameters<FakeOpenAiResponses["willAnswer"]>) {
  const openai = new FakeOpenAiResponses().willAnswer(...answers);
  openais.push(openai);
  const baseUrl = await openai.start();
  return { openai, judge: createOpenAiCallTurnJudge({ apiKey: "test-key", baseUrl, model: "gpt-6-luna" }) };
}

const CANARY = "canary-91c2-launch";
const input = {
  agents: ["Atlas", "Nova"],
  lines: [
    { speaker: "Ana", text: "Bruno, did you see the numbers?" },
    { speaker: "Bruno", text: `can one of you pull the launch date ${CANARY}` },
  ],
};
const signal = () => new AbortController().signal;

// fails if: the call does not go to the Responses API with the key, the model, a strict structured output, nothing
// stored and the conversation as data; or the chosen agent is not read back by its place in the list
it("asks the configured model which agent answers the line, and reads it back", async () => {
  const { openai, judge } = await fakeOpenAi({
    kind: "json",
    text: '{"respond":true,"agent":1}',
    usage: { input: 1000, cached: 200, output: 50, reasoning: 20 },
  });

  // #1338: the cached tokens apart from the input, the reasoning within the output, priced by Agora's table.
  expect(await judge.judge(input, { signal: signal() })).toEqual({
    agent: "Nova",
    usage: {
      inputTokens: 1000,
      outputTokens: 50,
      reasoningTokens: 20,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
      totalTokens: 1250,
      costUsd: 0.000127,
      billingPath: "api",
      priceVersion: "2026-11-24",
    },
  });
  expect(judge.model).toBe("gpt-6-luna");
  const [request] = openai.requests;
  expect(request?.path).toBe("/v1/responses");
  expect(request?.authorization).toBe("Bearer test-key");
  expect(request?.body).toMatchObject({
    model: "gpt-6-luna",
    store: false,
    text: {
      format: {
        type: "json_schema",
        name: "call_turn_judgement",
        strict: true,
        schema: {
          type: "object",
          properties: { respond: { type: "boolean" }, agent: { type: "integer" } },
          required: ["respond", "agent"],
          additionalProperties: false,
        },
      },
    },
  });
  expect(JSON.stringify(request?.body)).toContain(CANARY);
});

// fails if: a line the model judged to be between people is answered by an agent
it("reads a line between people as no agent", async () => {
  const { judge } = await fakeOpenAi({ kind: "json", text: '{"respond":false,"agent":0}' });

  expect((await judge.judge(input, { signal: signal() })).agent).toBe(null);
});

// fails if: a refusal, an agent outside the list or an answer off the schema passes as a judgement, or the error
// carries the conversation
it.each([
  ["a status other than 2xx", { kind: "status", status: 500 } as const, "The judge's call failed with status 500"],
  ["a refusal of the model", { kind: "refusal" } as const, "The judge's model refused to answer"],
  [
    "an agent outside the list",
    { kind: "json", text: '{"respond":true,"agent":2}' } as const,
    "The judge's model answered off the schema",
  ],
  [
    "an answer that is not JSON",
    { kind: "json", text: `Nova should ${CANARY}` } as const,
    "The judge's model answered off the schema",
  ],
])("%s fails with a CallTurnJudgeError", async (_case, answer, message) => {
  const { judge } = await fakeOpenAi(answer);

  const failure = await judge.judge(input, { signal: signal() }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(CallTurnJudgeError);
  expect(failure).toMatchObject({ message });
  expect(String(failure)).not.toContain(CANARY);
});

// fails if: aborting the signal does not stop a call the provider never answers
it("an aborted signal stops a call that never answers", async () => {
  const { judge } = await fakeOpenAi({ kind: "silent" });

  const failure = await judge.judge(input, { signal: AbortSignal.timeout(100) }).catch((error: unknown) => error);

  expect(failure).toMatchObject({ message: "The judge's call failed without an HTTP status" });
});

// fails if: a judge is created for a model Agora's price table does not know, whose calls could not be billed
it("refuses to be created for a model without a price", () => {
  expect(() => createOpenAiCallTurnJudge({ apiKey: "test-key", model: "gpt-unpriced" })).toThrow(
    "No price in model-prices.ts for: gpt-unpriced",
  );
});
