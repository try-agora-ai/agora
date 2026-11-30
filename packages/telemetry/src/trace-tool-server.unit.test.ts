import { metrics, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it } from "vitest";
import { safeSpanExporter } from "./safe-span-exporter.ts";
import { traceToolServerList } from "./telemetry.ts";

// #382: reading a Tool's operations from its MCP server is a span with the outcome and how many it offers, and a count
// by outcome; never the address nor the token (ADR-0014).

class TestReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const memory = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
  new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(safeSpanExporter(memory))] }),
);
const reader = new TestReader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
afterEach(() => memory.reset());

const canary = "zzcanary-private-content";

async function counted() {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.tool_server.call.count")
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
}

// fails if: a list read leaves no span named tool_server.list, or one without its outcome and count, or with the
// address or the token, or the count misses it
it("a list read becomes a span with its outcome and count, and is counted by outcome, with nothing else", async () => {
  const listed = await traceToolServerList(async () => ({
    ok: true as const,
    value: [{ name: "list_issues", url: `https://${canary}.test/mcp` }, { name: canary }],
  }));
  await traceToolServerList(async () => ({ ok: false as const, error: { code: "token_refused" } }));

  expect(listed.ok && listed.value).toHaveLength(2);
  const [read, refused] = memory.getFinishedSpans();
  expect(read?.name).toBe("tool_server.list");
  expect(read?.kind).toBe(SpanKind.CLIENT);
  expect(read?.attributes).toEqual({ "agora.tool_server.outcome": "ok", "agora.tool_server.operation_count": 2 });
  expect(refused?.attributes).toEqual({ "agora.tool_server.outcome": "token_refused" });
  expect(JSON.stringify(memory.getFinishedSpans())).not.toContain(canary);
  expect(await counted()).toEqual([
    { attributes: { "agora.tool_server.request": "list", "agora.tool_server.outcome": "ok" }, value: 1 },
    { attributes: { "agora.tool_server.request": "list", "agora.tool_server.outcome": "token_refused" }, value: 1 },
  ]);
});

// fails if: a read that throws leaves a span that looks like success, or carries the error's message
it("a list read that throws leaves its span failed, with the error's type only", async () => {
  const failure = await traceToolServerList(async () => {
    throw new TypeError(canary);
  }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TypeError);
  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({ "error.type": "TypeError" });
  expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: the count of operations no run can be offered is missing from the span, or reaches it on a refusal (#1402)
it("a list read counts on its span the operations its caller finds invalid, and only the count", async () => {
  const invalid = (operations: readonly { name: string }[]) => operations.filter((each) => each.name === canary).length;

  await traceToolServerList(
    async () => ({ ok: true as const, value: [{ name: "list_issues" }, { name: canary }, { name: canary }] }),
    invalid,
  );
  await traceToolServerList(async () => ({ ok: false as const, error: { code: "forbidden" } }), invalid);

  const [read, refused] = memory.getFinishedSpans();
  expect(read?.attributes).toEqual({
    "agora.tool_server.outcome": "ok",
    "agora.tool_server.operation_count": 3,
    "agora.tool_server.invalid_operation_count": 2,
  });
  expect(refused?.attributes).toEqual({ "agora.tool_server.outcome": "forbidden" });
  expect(JSON.stringify(memory.getFinishedSpans())).not.toContain(canary);
});
