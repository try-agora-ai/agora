import { afterEach, expect, it } from "vitest";
import { ProactivityClassifierError } from "../../ports/proactivity-classifier.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createOpenAiProactivityClassifier } from "./openai-proactivity-classifier.ts";

// #1045 (#539): the ProactivityClassifier's adapter for OpenAI, against OpenAI's Responses API faked on the network.

const openais: FakeOpenAiResponses[] = [];
afterEach(async () => {
  await Promise.all(openais.splice(0).map((openai) => openai.stop()));
});

async function fakeOpenAi(...answers: Parameters<FakeOpenAiResponses["willAnswer"]>) {
  const openai = new FakeOpenAiResponses().willAnswer(...answers);
  openais.push(openai);
  const baseUrl = await openai.start();
  return {
    openai,
    classifier: createOpenAiProactivityClassifier({ apiKey: "test-key", baseUrl, model: "gpt-6-luna" }),
  };
}

const CANARY = "canary-7f3a-print-shop";
const input = {
  profile: "call" as const,
  agent: { name: "Atlas", description: "Keeps the print shop's deals." },
  lines: [{ speaker: "Ana", text: `o valor com a gráfica ficou em quinze mil ${CANARY}` }],
  record: ["Decided on 2026-11-03: the print shop deal is R$ 12.000."],
  collections: ["Contracts"],
  hint: null,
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

// fails if: the call does not go to the Responses API with the key, the configured model, a strict structured output
// of the reason and the score, nothing stored, and the conversation as data; or the answer is not read back
it("asks the configured model for a structured proposal and reads it back", async () => {
  const { openai, classifier } = await fakeOpenAi({
    kind: "json",
    text: '{"reason":"contradicts_record","score":0.9}',
  });

  const proposal = await classifier.propose(input, { signal: signal() });

  expect(proposal).toEqual({ reason: "contradicts_record", score: 0.9, usage: LUNA_USAGE });
  expect(classifier.model).toBe("gpt-6-luna");
  expect(openai.requests).toHaveLength(1);
  const [request] = openai.requests;
  expect(request?.path).toBe("/v1/responses");
  expect(request?.authorization).toBe("Bearer test-key");
  expect(request?.body).toMatchObject({
    model: "gpt-6-luna",
    store: false,
    text: {
      format: {
        type: "json_schema",
        name: "proactivity_proposal",
        strict: true,
        schema: {
          type: "object",
          properties: {
            reason: {
              type: "string",
              enum: [
                "has_needed_fact",
                "contradicts_record",
                "unanswered_question",
                "corrects_mistake",
                "nothing_to_add",
              ],
            },
            score: { type: "number" },
          },
          required: ["reason", "score"],
          additionalProperties: false,
        },
      },
    },
  });
  expect(JSON.stringify(request?.body)).toContain(CANARY);
});

// fails if: a model that wraps the JSON in a code fence, as some do despite the format, is taken as off the schema
it("reads a proposal wrapped in a code fence", async () => {
  const { classifier } = await fakeOpenAi({
    kind: "json",
    text: '```json\n{"reason":"has_needed_fact","score":0.81}\n```',
  });

  expect(await classifier.propose(input, { signal: signal() })).toEqual({
    reason: "has_needed_fact",
    score: 0.81,
    usage: LUNA_USAGE,
  });
});

// fails if: a refusal of the provider, a refusal of the model or an answer off the schema passes as a proposal, or the
// error carries the conversation
it.each([
  ["a status other than 2xx", { kind: "status", status: 429 } as const, "The classifier's call failed with status 429"],
  ["a refusal of the model", { kind: "refusal" } as const, "The classifier's model refused to answer"],
  [
    "a reason outside the closed list",
    { kind: "json", text: '{"reason":"wants_to_chat","score":0.99}' } as const,
    "The classifier's model answered off the schema",
  ],
  [
    "a score outside 0 to 1",
    { kind: "json", text: '{"reason":"has_needed_fact","score":1.5}' } as const,
    "The classifier's model answered off the schema",
  ],
  [
    "an answer that is not JSON",
    { kind: "json", text: `I would say ${CANARY}` } as const,
    "The classifier's model answered off the schema",
  ],
])("%s fails with a ProactivityClassifierError", async (_case, answer, message) => {
  const { classifier } = await fakeOpenAi(answer);

  const failure = await classifier.propose(input, { signal: signal() }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ProactivityClassifierError);
  expect(failure).toMatchObject({ message });
  expect(String(failure)).not.toContain(CANARY);
});

// fails if: aborting the signal does not stop a call the provider never answers
it("an aborted signal stops a call that never answers", async () => {
  const { classifier } = await fakeOpenAi({ kind: "silent" });

  const failure = await classifier
    .propose(input, { signal: AbortSignal.timeout(100) })
    .catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ProactivityClassifierError);
  expect(failure).toMatchObject({ message: "The classifier's call failed without an HTTP status" });
});
