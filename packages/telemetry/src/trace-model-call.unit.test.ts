import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it, vi } from "vitest";
import { safeSpanExporter } from "./safe-span-exporter.ts";
import { traceModelCall } from "./telemetry.ts";

// The global provider, as startTelemetry registers it, with its spans reaching memory through the safe exporter.
const memory = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
  new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(safeSpanExporter(memory))] }),
);
afterEach(() => {
  memory.reset();
  vi.restoreAllMocks();
});

const canary = "zzcanary-private-content";

// fails if: the safe exporter drops the subscription billing/provider or exports credential content
it("exports billing and provider metadata without credentials", async () => {
  const prompt = { billing: "subscription" as const, provider: "anthropic", credential: canary };
  await traceModelCall("claude-sonnet-4-6", async () => ({ text: canary }), prompt);
  expect(memory.getFinishedSpans()[0]?.attributes).toMatchObject({
    "agora.run.billing": "subscription",
    "gen_ai.provider.name": "anthropic",
  });
  expect(JSON.stringify(memory.getFinishedSpans())).not.toContain(canary);
});

// fails if: provider deltas leave no TTFT/last-token timing on the exported span, or timing copies content
it("a streamed model call records the first and last token times without its content", async () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await traceModelCall("gpt-4.1-mini", async (...args: unknown[]) => {
    const timing = args[0];
    if (typeof timing === "function") {
      timing("request");
      now = 1250;
      timing("token");
      now = 1750;
      timing("token");
      now = 2000;
      timing("end");
    }
    return { text: canary };
  });
  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "gen_ai.response.time_to_first_token": 0.25,
    "agora.gen_ai.time_to_last_token": 0.75,
  });
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: the model's call leaves no span, or one without the model, the tokens, the cost or its duration
it("a model's call becomes a client span with the model, the tokens and the cost", async () => {
  const reply = await traceModelCall("gpt-4.1-mini", async () => ({
    text: canary,
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.0061 },
  }));

  expect(reply.text).toBe(canary);
  const [span] = memory.getFinishedSpans();
  expect(span?.name).toBe("chat gpt-4.1-mini");
  expect(span?.kind).toBe(SpanKind.CLIENT);
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "gen_ai.usage.input_tokens": 1000,
    "gen_ai.usage.output_tokens": 500,
    "gen_ai.usage.cache_read.input_tokens": 0,
    "gen_ai.usage.cache_write.input_tokens": 0,
    "agora.gen_ai.cost_usd": 0.0061,
  });
  expect(span?.status).toEqual({ code: SpanStatusCode.UNSET });
  expect(span?.ended).toBe(true);
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: the tokens of the section of the run's context (#315) are not in the model's span, or its text is
it("a model's call carries the tokens of the run's context section, never its text", async () => {
  await traceModelCall(
    "gpt-4.1-mini",
    async () => ({
      text: canary,
      usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.0061 },
    }),
    { contextSectionTokens: 70 },
  );

  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "agora.run.context_section.tokens": 70,
    "gen_ai.usage.input_tokens": 1000,
    "gen_ai.usage.output_tokens": 500,
    "gen_ai.usage.cache_read.input_tokens": 0,
    "gen_ai.usage.cache_write.input_tokens": 0,
    "agora.gen_ai.cost_usd": 0.0061,
  });
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: the input tokens leave out those read from or written to the provider's cache, which the convention
// counts in them (1,000 new tokens and 2,000 cached are exported as 1,000), or the cached ones are not in their own
// attributes
it("the input tokens of a model's call include the cached ones, which also have their own attributes", async () => {
  await traceModelCall("gpt-4.1-mini", async () => ({
    text: canary,
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 300, costUsd: 0.007 },
  }));

  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "gen_ai.usage.input_tokens": 3300,
    "gen_ai.usage.output_tokens": 500,
    "gen_ai.usage.cache_read.input_tokens": 2000,
    "gen_ai.usage.cache_write.input_tokens": 300,
    "agora.gen_ai.cost_usd": 0.007,
  });
});

// #1302: fails if: the reasoning tokens of a call do not reach the span as their own count, or the reasoning's text does
it("a model's call that reasoned carries its reasoning tokens apart, inside the output's, never the reasoning", async () => {
  await traceModelCall("gpt-6-luna", async () => ({
    text: canary,
    reasoning: canary,
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      reasoningTokens: 320,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.004,
    },
  }));

  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-6-luna",
    "gen_ai.usage.input_tokens": 1000,
    "gen_ai.usage.output_tokens": 500,
    "gen_ai.usage.reasoning.output_tokens": 320,
    "gen_ai.usage.cache_read.input_tokens": 0,
    "gen_ai.usage.cache_write.input_tokens": 0,
    "agora.gen_ai.cost_usd": 0.004,
  });
});

// fails if: a call cut short (#37), whose usage the provider reports as zero though it charged what it sent, exports
// zero tokens and zero cost as if they were known
it("a model's call cut short leaves a span without tokens nor cost", async () => {
  const reply = await traceModelCall("gpt-4.1-mini", async () => ({ kind: "aborted", text: canary }));

  expect(reply.text).toBe(canary);
  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({ "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-4.1-mini" });
  expect(span?.ended).toBe(true);
});

// fails if: a failed call leaves its span without the error status and a type for it, or the call's error is lost
it.each([
  { error: Object.assign(new Error(canary), { name: "AgentRuntimeError", status: 503 }), type: "503" },
  { error: Object.assign(new Error(canary), { name: "AgentRuntimeError" }), type: "AgentRuntimeError" },
  { error: canary, type: "_OTHER" },
])("a failed call marks its span with the error and error.type $type", async ({ error, type }) => {
  const failed = await traceModelCall("gpt-4.1-mini", () => Promise.reject(error)).catch((thrown: unknown) => thrown);

  expect(failed).toBe(error);
  const [span] = memory.getFinishedSpans();
  expect(span?.name).toBe("chat gpt-4.1-mini");
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "error.type": type,
  });
  expect(span?.status).toEqual({ code: SpanStatusCode.ERROR });
  expect(JSON.stringify(span).toLowerCase()).not.toContain(canary);
});

// fails if: a call through the LLM gateway does not say so, or its failure reads the same whether the gateway or the
// provider behind it failed (#1225, ADR-0141)
it.each([
  { failedAt: "gateway", status: undefined, expected: "gateway_unreachable" },
  { failedAt: "gateway", status: 404, expected: "gateway_404" },
  { failedAt: "provider", status: 503, expected: "503" },
])(
  "a call through the gateway that failed at the $failedAt records $expected",
  async ({ failedAt, status, expected }) => {
    const failure = Object.assign(new Error(canary), { name: "AgentRuntimeError", failedAt, status });

    await expect(
      traceModelCall(
        "claude-opus-5-5",
        async () => {
          throw failure;
        },
        { billing: "api", provider: "anthropic", route: "gateway" },
      ),
    ).rejects.toBe(failure);

    expect(memory.getFinishedSpans()[0]?.attributes).toMatchObject({
      "gen_ai.provider.name": "anthropic",
      "agora.model.route": "gateway",
      "error.type": expected,
    });
    expect(JSON.stringify(memory.getFinishedSpans())).not.toContain(canary);
  },
);

// fails if: the span of a call does not say which version of Agora's price table priced it, also when the reply fails
// or is cut short after a call the run already paid for (#1313, review)
it.each([
  ["finishes", async () => ({ text: canary })],
  [
    "fails",
    async () => {
      throw new Error(canary);
    },
  ],
])("a model's call carries the price table's version when the reply %s", async (_end, call) => {
  await traceModelCall("gpt-6-luna", call, { priceVersion: "2026-11-24" }).catch(() => undefined);

  expect(memory.getFinishedSpans()[0]?.attributes).toMatchObject({ "agora.price.version": "2026-11-24" });
});
