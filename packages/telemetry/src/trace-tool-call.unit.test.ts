import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it } from "vitest";
import { safeSpanExporter } from "./safe-span-exporter.ts";
import { traceToolCall } from "./telemetry.ts";

// #250: each call of a tool of a run is a span, as the generative AI convention names it, through the safe exporter.

const memory = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
  new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(safeSpanExporter(memory))] }),
);
afterEach(() => memory.reset());

const canary = "zzcanary-private-content";

// fails if: a call of a tool leaves no span, or one without the tool or the count of results, or with what it read
it("a call of a tool becomes a span with the tool and its count of results, and nothing it read", async () => {
  const output = await traceToolCall("search_library", async () => ({ content: canary, resultCount: 3 }));

  expect(output.content).toBe(canary);
  const [span] = memory.getFinishedSpans();
  expect(span?.name).toBe("execute_tool search_library");
  expect(span?.kind).toBe(SpanKind.INTERNAL);
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "search_library",
    "agora.tool.result_count": 3,
  });
  expect(span?.status).toEqual({ code: SpanStatusCode.UNSET });
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: a search's span does not say how many chunks it asked for and whether it was cut by time (#319)
it("a search's span says how many chunks it asked for and whether it was cut by time", async () => {
  await traceToolCall("search_library", async () => ({
    content: canary,
    resultCount: 2,
    search: { topK: 32, cutByTime: true },
  }));

  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "search_library",
    "agora.tool.result_count": 2,
    "agora.tool.top_k": 32,
    "agora.tool.time_cut": true,
  });
});

// fails if: a search whose chunks the Room Output Gate left out does not say how many on its span, or that number
// does not leave through the safe exporter (#307)
it("a search's span says how many results the gate left out", async () => {
  await traceToolCall("search_library", async () => ({
    content: canary,
    resultCount: 1,
    search: { topK: 8, cutByTime: false },
    dropped: 2,
  }));

  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "search_library",
    "agora.tool.result_count": 1,
    "agora.tool.top_k": 8,
    "agora.tool.time_cut": false,
    "agora.tool.result_dropped": 2,
  });
});

// fails if: a tool that throws leaves a span that looks like success, or carries the error's message
it("a tool that throws leaves its span failed, with the error's type only", async () => {
  const failure = await traceToolCall("search_library", async () => {
    throw new TypeError(canary);
  }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TypeError);
  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "search_library",
    "error.type": "TypeError",
  });
  expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: a span named like a tool's but with something a person wrote in the name leaves with that name
it("a span named like a tool's leaves under that name only when the tool is a name of the code", () => {
  const tracer = trace.getTracer("test");
  tracer.startSpan("execute_tool search_library").end();
  tracer.startSpan(`execute_tool ${canary} said`).end();

  expect(memory.getFinishedSpans().map((span) => span.name)).toEqual(["execute_tool search_library", "span"]);
});
