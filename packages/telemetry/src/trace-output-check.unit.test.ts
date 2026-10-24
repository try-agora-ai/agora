import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it } from "vitest";
import { safeSpanExporter } from "./safe-span-exporter.ts";
import { traceOutputCheck } from "./telemetry.ts";

// #302: each attempt of the Output Checker's step is a span with its verdict, score and latency, through the safe
// exporter, and never the reply nor a chunk.

const memory = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
  new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(safeSpanExporter(memory))] }),
);
afterEach(() => memory.reset());

const canary = "zzcanary-private-content";

// fails if: a verdict leaves no span named output_check, or one without the verdict, the score or the latency, or
// with anything else the step returned
it("a verdict becomes a span with the verdict, the score and the latency, and nothing else", async () => {
  const check = await traceOutputCheck(async () => ({
    type: "output_check.flagged" as const,
    score: 0.2,
    latencyMs: 640,
    reason: null,
    recorded: true,
    reply: canary,
  }));

  expect(check.reply).toBe(canary);
  const [span] = memory.getFinishedSpans();
  expect(span?.name).toBe("output_check");
  expect(span?.kind).toBe(SpanKind.INTERNAL);
  expect(span?.attributes).toEqual({
    "agora.output_check.verdict": "flagged",
    "agora.output_check.score": 0.2,
    "agora.output_check.latency_ms": 640,
  });
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: a failure's span lacks why it failed, or carries a score
it("a failure becomes a span with its reason and no score", async () => {
  await traceOutputCheck(async () => ({
    type: "output_check.failed" as const,
    score: null,
    latencyMs: 8_000,
    reason: "timeout" as const,
    recorded: true,
  }));

  expect(memory.getFinishedSpans()[0]?.attributes).toEqual({
    "agora.output_check.verdict": "failed",
    "agora.output_check.latency_ms": 8_000,
    "agora.output_check.reason": "timeout",
  });
});

// fails if: a step that throws leaves a span that looks like success, or carries the error's message
it("a step that throws leaves its span failed, with the error's type only", async () => {
  const failure = await traceOutputCheck(async () => {
    throw new TypeError(canary);
  }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TypeError);
  const [span] = memory.getFinishedSpans();
  expect(span?.name).toBe("output_check");
  expect(span?.attributes).toEqual({ "error.type": "TypeError" });
  expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  expect(JSON.stringify(span)).not.toContain(canary);
});
