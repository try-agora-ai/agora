import { afterEach, expect, it } from "vitest";
import { OutputCheckerError } from "../../ports/output-checker.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createOpenAiOutputChecker } from "./openai-output-checker.ts";

// #302: the Output Checker's adapter for OpenAI, against OpenAI's Responses API faked on the network.

const openais: FakeOpenAiResponses[] = [];
afterEach(async () => {
  await Promise.all(openais.splice(0).map((openai) => openai.stop()));
});

async function fakeOpenAi(...answers: Parameters<FakeOpenAiResponses["willAnswer"]>) {
  const openai = new FakeOpenAiResponses().willAnswer(...answers);
  openais.push(openai);
  const baseUrl = await openai.start();
  return { openai, checker: createOpenAiOutputChecker({ apiKey: "test-key", baseUrl, model: "gpt-4.1" }) };
}

const input = { reply: "We ship on Friday :cite[1].", sources: ["We ship on Friday, after the review."] };
const signal = () => new AbortController().signal;

// fails if: the call does not go to the Responses API with the key, the configured model, a structured output of the
// verdict and the score, nothing stored, and the reply and the chunks as data; or the answer is not read back
it("asks the configured model for a structured verdict and reads it back", async () => {
  const { openai, checker } = await fakeOpenAi({ kind: "json", text: '{"verdict":"unsupported","score":0.25}' });

  const verdict = await checker.check(input, { signal: signal() });

  // #1338: 100 tokens in and 10 out, priced by Agora's table for GPT-4.1.
  expect(verdict).toEqual({
    verdict: "unsupported",
    score: 0.25,
    usage: {
      inputTokens: 100,
      outputTokens: 10,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 110,
      costUsd: 0.00028,
      billingPath: "api",
      priceVersion: "2026-11-24",
    },
  });
  expect(openai.requests).toHaveLength(1);
  const [request] = openai.requests;
  expect(request?.path).toBe("/v1/responses");
  expect(request?.authorization).toBe("Bearer test-key");
  expect(request?.body).toMatchObject({
    model: "gpt-4.1",
    store: false,
    text: {
      format: {
        type: "json_schema",
        name: "output_check",
        strict: true,
        schema: {
          type: "object",
          properties: { verdict: { type: "string", enum: ["supported", "unsupported"] }, score: { type: "number" } },
          required: ["verdict", "score"],
          additionalProperties: false,
        },
      },
    },
  });
  const user = JSON.stringify(request?.body);
  expect(user).toContain(JSON.stringify(JSON.stringify(input)).slice(1, -1));
});

// fails if: a refusal of the provider, a refusal of the model or an answer off the schema passes as a verdict, or the
// error carries what the provider said
it.each([
  [
    "a status other than 2xx",
    { kind: "status", status: 429 } as const,
    "The Output Checker's call failed with status 429",
  ],
  ["a refusal of the model", { kind: "refusal" } as const, "The Output Checker's model refused to answer"],
  [
    "an answer off the schema",
    { kind: "json", text: '{"verdict":"maybe","score":2}' } as const,
    "The Output Checker's model answered off the schema",
  ],
  [
    "an answer that is not JSON",
    { kind: "json", text: "supported" } as const,
    "The Output Checker's model answered off the schema",
  ],
])("%s fails with an OutputCheckerError", async (_case, answer, message) => {
  const { checker } = await fakeOpenAi(answer);

  const failure = await checker.check(input, { signal: signal() }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(OutputCheckerError);
  expect(failure).toMatchObject({ message });
});

// fails if: aborting the signal does not stop a call the provider never answers
it("an aborted signal stops a call that never answers", async () => {
  const { checker } = await fakeOpenAi({ kind: "silent" });

  const failure = await checker.check(input, { signal: AbortSignal.timeout(100) }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(OutputCheckerError);
  expect(failure).toMatchObject({ message: "The Output Checker's call failed without an HTTP status" });
});
