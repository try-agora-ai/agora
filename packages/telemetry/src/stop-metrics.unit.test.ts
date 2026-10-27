import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordRunStop } from "./stop-metrics.ts";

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

// fails if: a stop is not counted by the state the run was in, or carries anything else: the workspace, the Room, the
// run, who stopped it (#387)
it("stops count by the state the run was stopped in, with nothing else", async () => {
  recordRunStop("queued");
  recordRunStop("working");
  recordRunStop("working");
  recordRunStop("awaiting_approval");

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
    { name: "agora.run.stop.count", unit: "{run}", attributes: { "agora.run.stopped_from": "queued" }, value: 1 },
    { name: "agora.run.stop.count", unit: "{run}", attributes: { "agora.run.stopped_from": "working" }, value: 2 },
    {
      name: "agora.run.stop.count",
      unit: "{run}",
      attributes: { "agora.run.stopped_from": "awaiting_approval" },
      value: 1,
    },
  ]);
});
