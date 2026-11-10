import { metrics, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AggregationTemporality, MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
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

class TestReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

// Each collection contains only the calls of its test, so independent recall dimensions keep exact assertions.
const reader = new TestReader({ aggregationTemporalitySelector: () => AggregationTemporality.DELTA });
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

/** The calls of tools counted so far, by their attributes. */
async function toolCallsCounted() {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.run.tool.call.count")
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
}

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

// fails if: a wait for another run leaves no span named by its tool, or one without how it ended and how long it waited,
// or with what the run waited for posted, or it is not counted by how it ended (#385)
it("a wait for another run becomes a span with how it ended and how long it waited, counted by how it ended", async () => {
  await traceToolCall("wait_for_run", async () => ({
    content: canary,
    resultCount: 1,
    outcome: "answered",
    waitedMs: 41_250,
  }));
  await traceToolCall("wait_for_run", async () => ({
    content: canary,
    resultCount: 0,
    outcome: "timeout",
    waitedMs: 600_000,
  }));

  const spans = memory.getFinishedSpans();
  expect(spans.map((span) => span.name)).toEqual(["execute_tool wait_for_run", "execute_tool wait_for_run"]);
  expect(spans[0]?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "wait_for_run",
    "agora.tool.result_count": 1,
    "agora.tool.outcome": "answered",
    "agora.tool.waited_ms": 41_250,
  });
  expect(JSON.stringify(spans)).not.toContain(canary);
  expect(await toolCallsCounted()).toEqual(
    expect.arrayContaining([
      { attributes: { "gen_ai.tool.name": "wait_for_run", "agora.tool.result": "answered" }, value: 1 },
      { attributes: { "gen_ai.tool.name": "wait_for_run", "agora.tool.result": "timeout" }, value: 1 },
    ]),
  );
});

// fails if: a call that read the Room's history is not measured as a recall with its count of results, or a call of
// another tool is, or the measure carries anything but the tool's name (#986)
it("a call that read the Room's history is measured as a recall, by tool, with how many messages it gave", async () => {
  await traceToolCall("search_room_history", async () => ({ content: canary, resultCount: 4, recall: true as const }));
  await traceToolCall("read_room_messages", async () => ({ content: canary, resultCount: 0, recall: true as const }));
  await traceToolCall("search_library", async () => ({ content: canary, resultCount: 3 }));

  const { resourceMetrics } = await reader.collect();
  const recalls = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.memory.recall")
    .flatMap((metric) =>
      metric.dataPoints.map(({ attributes, value }) =>
        typeof value === "number" ? { attributes, value } : { attributes, count: value.count, sum: value.sum },
      ),
    );
  expect(recalls).toEqual([
    { attributes: { "gen_ai.tool.name": "search_room_history" }, count: 1, sum: 4 },
    { attributes: { "gen_ai.tool.name": "read_room_messages" }, count: 1, sum: 0 },
  ]);
  expect(JSON.stringify(recalls)).not.toContain(canary);
});

// fails if: combining scope and date-presence metadata loses either dimension or includes private recall data
it("measures the scope and historical filter together without recording dates, identifiers or content", async () => {
  await traceToolCall("recall_memory", async () => ({
    content: canary,
    resultCount: 2,
    recall: true as const,
    recallScope: "room" as const,
    asOf: true,
  }));
  await traceToolCall("recall_memory", async () => ({
    content: canary,
    resultCount: 3,
    recall: true as const,
    recallScope: "my_rooms" as const,
    asOf: false,
  }));
  const { resourceMetrics } = await reader.collect();
  const recalls = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.memory.recall")
    .flatMap((metric) =>
      metric.dataPoints
        .filter((point) => point.attributes["gen_ai.tool.name"] === "recall_memory")
        .map(({ attributes, value }) =>
          typeof value === "number" ? { attributes, value } : { attributes, count: value.count, sum: value.sum },
        ),
    );
  expect(recalls).toEqual([
    {
      attributes: { "gen_ai.tool.name": "recall_memory", "agora.memory.scope": "room", as_of: true },
      count: 1,
      sum: 2,
    },
    {
      attributes: { "gen_ai.tool.name": "recall_memory", "agora.memory.scope": "my_rooms", as_of: false },
      count: 1,
      sum: 3,
    },
  ]);
  expect(JSON.stringify(recalls)).not.toContain(canary);
});

// fails if: historical and current memory recalls are indistinguishable or a requested date enters telemetry
it("measures memory recall by the presence of a historical filter without recording the date", async () => {
  await traceToolCall("recall_memory", async () => ({
    content: canary,
    resultCount: 2,
    recall: true as const,
    asOf: true,
  }));
  await traceToolCall("recall_memory", async () => ({
    content: canary,
    resultCount: 1,
    recall: true as const,
    asOf: false,
  }));
  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.memory.recall")
    .flatMap((metric) =>
      metric.dataPoints.map(({ attributes, value }) => ({
        attributes,
        sum: typeof value === "number" ? value : value.sum,
      })),
    )
    .filter((point) => point.attributes["gen_ai.tool.name"] === "recall_memory");
  expect(points).toEqual([
    { attributes: { "gen_ai.tool.name": "recall_memory", as_of: true }, sum: 2 },
    { attributes: { "gen_ai.tool.name": "recall_memory", as_of: false }, sum: 1 },
  ]);
  expect(JSON.stringify(points)).not.toContain(canary);
});

// fails if: Room and my_rooms recalls cannot be distinguished, or memory content reaches metric attributes
it("measures memory recall by its closed scope without content or identifiers", async () => {
  await traceToolCall("recall_memory", async () => ({
    content: canary,
    resultCount: 2,
    recall: true as const,
    recallScope: "room" as const,
  }));
  await traceToolCall("recall_memory", async () => ({
    content: canary,
    resultCount: 3,
    recall: true as const,
    recallScope: "my_rooms" as const,
  }));
  const { resourceMetrics } = await reader.collect();
  const recalls = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.memory.recall")
    .flatMap((metric) =>
      metric.dataPoints
        .filter((point) => point.attributes["gen_ai.tool.name"] === "recall_memory")
        .map(({ attributes, value }) =>
          typeof value === "number" ? { attributes, value } : { attributes, count: value.count, sum: value.sum },
        ),
    );
  expect(recalls).toEqual([
    { attributes: { "gen_ai.tool.name": "recall_memory", "agora.memory.scope": "room" }, count: 1, sum: 2 },
    { attributes: { "gen_ai.tool.name": "recall_memory", "agora.memory.scope": "my_rooms" }, count: 1, sum: 3 },
  ]);
  expect(JSON.stringify(recalls)).not.toContain(canary);
});
