import { afterEach, expect, it } from "vitest";
import { TurnJudgeError } from "../../ports/turn-judge.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createOpenAiTurnJudge } from "./openai-turn-judge.ts";

// #1307, #1328: the judge of a line no rule of the turn decides (to an agent, or between people), in the chat and in a
// call, against OpenAI's Responses API faked on the network.

const openais: FakeOpenAiResponses[] = [];
afterEach(async () => {
  await Promise.all(openais.splice(0).map((openai) => openai.stop()));
});

async function fakeOpenAi(...answers: Parameters<FakeOpenAiResponses["willAnswer"]>) {
  const openai = new FakeOpenAiResponses().willAnswer(...answers);
  openais.push(openai);
  const baseUrl = await openai.start();
  return { openai, judge: createOpenAiTurnJudge({ apiKey: "test-key", baseUrl, model: "gpt-6-luna" }) };
}

const CANARY = "canary-91c2-launch";
const input = {
  channel: "voice" as const,
  agents: [
    { name: "Atlas", description: "Keeps the marketing team's dates." },
    { name: "Nova", description: "Data analyst." },
  ],
  people: ["Ana", "Bruno"],
  mustAnswer: false,
  lines: [
    { speaker: "Ana", text: "Bruno, did you see the numbers?" },
    { speaker: "Bruno", text: `can one of you pull the launch date ${CANARY}` },
  ],
};
/** #1338: the fake's usage, 100 tokens in and 10 out, priced by Agora's table for GPT-6 Luna. */
const LUNA_USAGE = {
  inputTokens: 100,
  outputTokens: 10,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 110,
  costUsd: 0.000015,
  billingPath: "api",
  priceVersion: "2026-11-24",
};
const signal = () => new AbortController().signal;

// fails if: the call does not go to the Responses API with the key, the model, a strict structured output, nothing
// stored and the conversation, the agents' descriptions and the channel as data; or the chosen agent is not read back
// by its place in the list
it("asks the configured model which agent answers the line, and reads it back", async () => {
  const { openai, judge } = await fakeOpenAi({
    kind: "json",
    text: '{"reason":"agent_expertise","respond":true,"agents":[1]}',
    usage: { input: 1000, cached: 200, output: 50, reasoning: 20 },
  });

  // #1338: the cached tokens apart from the input, the reasoning within the output, priced by Agora's table.
  expect(await judge.judge(input, { signal: signal() })).toEqual({
    agents: ["Nova"],
    reason: "agent_expertise",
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
        name: "turn_judgement",
        strict: true,
        schema: {
          type: "object",
          properties: {
            respond: { type: "boolean" },
            agents: { type: "array", items: { type: "integer" } },
          },
          required: ["reason", "respond", "agents"],
          additionalProperties: false,
        },
      },
    },
  });
  expect(JSON.stringify(request?.body)).toContain(CANARY);
  expect(JSON.stringify(request?.body)).toContain("Data analyst.");
});

// fails if: a line that asks several agents loses all but one of them
it("reads back every agent a line asks, once each", async () => {
  const { judge } = await fakeOpenAi({
    kind: "json",
    text: '{"reason":"to_an_agent","respond":true,"agents":[1,0,1]}',
  });

  expect(await judge.judge(input, { signal: signal() })).toEqual({
    agents: ["Nova", "Atlas"],
    reason: "to_an_agent",
    usage: LUNA_USAGE,
  });
});

// fails if: a line the model judged to be between people is answered by an agent
it("reads a line between people as no agent", async () => {
  const { judge } = await fakeOpenAi({ kind: "json", text: '{"reason":"between_people","respond":false,"agents":[]}' });

  expect(await judge.judge(input, { signal: signal() })).toEqual({
    agents: [],
    reason: "between_people",
    usage: LUNA_USAGE,
  });
});

// fails if: a refusal, an agent outside the list or an answer off the schema passes as a judgement, or the error
// carries the conversation
it.each([
  ["a status other than 2xx", { kind: "status", status: 500 } as const, "The judge's call failed with status 500"],
  ["a refusal of the model", { kind: "refusal" } as const, "The judge's model refused to answer"],
  [
    "an agent outside the list",
    { kind: "json", text: '{"reason":"to_an_agent","respond":true,"agents":[2]}' } as const,
    "The judge's model answered off the schema",
  ],
  [
    "an answer that is not JSON",
    { kind: "json", text: `Nova should ${CANARY}` } as const,
    "The judge's model answered off the schema",
  ],
  [
    "an answer to respond that names no agent",
    { kind: "json", text: '{"reason":"to_the_group","respond":true,"agents":[]}' } as const,
    "The judge's model answered off the schema",
  ],
])("%s fails with a TurnJudgeError", async (_case, answer, message) => {
  const { judge } = await fakeOpenAi(answer);

  const failure = await judge.judge(input, { signal: signal() }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TurnJudgeError);
  expect(failure).toMatchObject({ message });
  expect(String(failure)).not.toContain(CANARY);
});

// fails if: aborting the signal does not stop a call the provider never answers
it("an aborted signal stops a call that never answers", async () => {
  const { judge } = await fakeOpenAi({ kind: "silent" });

  const failure = await judge.judge(input, { signal: AbortSignal.timeout(100) }).catch((error: unknown) => error);

  expect(failure).toMatchObject({ message: "The judge's call failed without an HTTP status" });
});

// fails if: a judge is created for a model Agora's price table does not know, whose calls could not be billed (#1338)
it("refuses to be created for a model without a price", () => {
  expect(() => createOpenAiTurnJudge({ apiKey: "test-key", model: "gpt-unpriced" })).toThrow(
    "No price in model-prices.ts for: gpt-unpriced",
  );
});

// fails if: a refused answer, which the provider charged, loses its usage (#1338)
it("a refused answer still carries what the call cost", async () => {
  const { judge } = await fakeOpenAi({ kind: "refusal" });

  const failure = await judge.judge(input, { signal: signal() }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TurnJudgeError);
  expect((failure as TurnJudgeError).usage).toEqual(LUNA_USAGE);
});
