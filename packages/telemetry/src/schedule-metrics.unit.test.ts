import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordRunStarted } from "./schedule-metrics.ts";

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

// fails if: a run's start in its Room's schedule does not record how long it waited queued and how many runs work in
// the Room, or either carries anything else: the workspace, the Room, the agent, the run (#383)
it("a run's start records its wait in seconds and the runs working in its Room, with no attribute", async () => {
  recordRunStarted({ waitedMs: 1500, activeInRoom: 2 });
  recordRunStarted({ waitedMs: 500, activeInRoom: 3 });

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
  expect(points).toMatchObject([
    { name: "agora.schedule.wait", unit: "s", attributes: {}, value: { count: 2, sum: 2 } },
    { name: "agora.schedule.active", unit: "{run}", attributes: {}, value: { count: 2, sum: 5 } },
  ]);
  expect(points.map(({ attributes }) => attributes)).toEqual([{}, {}]);
});
