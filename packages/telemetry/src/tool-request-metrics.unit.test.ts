import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordToolRequestDecision } from "./tool-request-metrics.ts";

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

// fails if: a decision on a request for a Tool is not counted by result, or the count carries anything else (ADR-0014)
it("each decision on a request for a Tool is counted by result, and by nothing else", async () => {
  recordToolRequestDecision("accepted");
  recordToolRequestDecision("accepted");
  recordToolRequestDecision("forbidden");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toEqual([
    { name: "agora.tool_request.decision.count", attributes: { "agora.tool_request.result": "accepted" }, value: 2 },
    { name: "agora.tool_request.decision.count", attributes: { "agora.tool_request.result": "forbidden" }, value: 1 },
  ]);
});
