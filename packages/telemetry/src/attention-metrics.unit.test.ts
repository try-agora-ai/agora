import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordAttentionSent } from "./attention-metrics.ts";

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

// fails if: the notices sent to people are not counted by kind, a kind sent to nobody is counted, or a notice carries
// anything else: the workspace, the Room, the person (#388)
it("notices count by kind, one per person told, with nothing else", async () => {
  recordAttentionSent("approval", 3);
  recordAttentionSent("run_end", 1);
  recordAttentionSent("approval", 0);
  recordAttentionSent("approval", 2);

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        unit: metric.descriptor.unit,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toEqual([
    { name: "agora.attention.sent", unit: "{notice}", attributes: { "agora.attention.kind": "approval" }, value: 5 },
    { name: "agora.attention.sent", unit: "{notice}", attributes: { "agora.attention.kind": "run_end" }, value: 1 },
  ]);
});
