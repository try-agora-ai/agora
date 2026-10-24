import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { expect, it } from "vitest";
import { countDroppedToolResults, markGateDecision } from "./gate-metrics.ts";

class TestReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const reader = new TestReader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
const spans = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spans)] });
// The context manager, so the span a step runs in is the active one, as in the worker.
provider.register();
const tracer = provider.getTracer("test");

async function points() {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        attributes: point.attributes,
        value: point.value,
      })),
    );
}

// fails if: the gate's decisions are not counted by decision, the span of the post does not say the decision and the
// redos so far, or anything else goes with them (#305, ADR-0014)
it("each decision of the gate is counted by decision, and the post's span says it with the redos so far", async () => {
  for (const [decision, redoCount] of [
    ["redone", 0],
    ["redone", 1],
    ["released", 2],
  ] as const) {
    tracer.startActiveSpan("RunActivity:postReply", (span) => {
      markGateDecision({ decision, redoCount });
      span.end();
    });
  }

  expect(spans.getFinishedSpans().map((span) => span.attributes)).toEqual([
    { "agora.gate.decision": "redone", "agora.gate.redo_count": 0 },
    { "agora.gate.decision": "redone", "agora.gate.redo_count": 1 },
    { "agora.gate.decision": "released", "agora.gate.redo_count": 2 },
  ]);
  expect(await points()).toEqual([
    { name: "agora.gate.decision.count", attributes: { "agora.gate.decision": "redone" }, value: 2 },
    { name: "agora.gate.decision.count", attributes: { "agora.gate.decision": "released" }, value: 1 },
  ]);
});

// fails if: the chunks G2 left out are not counted by tool, or a search that left none out adds a point (#307)
it("the results the gate left out of a tool's call are counted by tool", async () => {
  countDroppedToolResults("search_library", 2);
  countDroppedToolResults("search_library", 0);
  countDroppedToolResults("search_library", 1);

  expect((await points()).filter((point) => point.name === "agora.gate.tool_result.dropped")).toEqual([
    { name: "agora.gate.tool_result.dropped", attributes: { "gen_ai.tool.name": "search_library" }, value: 3 },
  ]);
});
