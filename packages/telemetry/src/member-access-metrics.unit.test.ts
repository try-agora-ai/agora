import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordMemberAccessChanges } from "./member-access-metrics.ts";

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

// fails if: the suspensions and returns of members are not counted each by its own counter, a change of nobody adds a
// point, or a count carries anything, such as the workspace, the Room or the person (ADR-0014)
it("suspensions and returns are counted, each by its counter, with no attribute", async () => {
  recordMemberAccessChanges({ suspended: 2, reinstated: 0 });
  recordMemberAccessChanges({ suspended: 1, reinstated: 1 });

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
    { name: "agora.room.member.suspended", attributes: {}, value: 3 },
    { name: "agora.room.member.reinstated", attributes: {}, value: 1 },
  ]);
});
