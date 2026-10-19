import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordGrantChange } from "./library-metrics.ts";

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

// fails if: a grant or a revocation does not move the count of active grants, or the count carries an attribute (a
// workspace's id would be one per workspace, ADR-0014)
it("each grant adds one to the active grants and each revocation takes one, without any attribute", async () => {
  recordGrantChange("grant");
  recordGrantChange("grant");
  recordGrantChange("grant");
  recordGrantChange("revoke");

  const { resourceMetrics } = await reader.collect();
  const exported = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .map((metric) => ({
      name: metric.descriptor.name,
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(exported).toEqual([
    { name: "agora.library.grant.active", unit: "{grant}", points: [{ attributes: {}, value: 2 }] },
  ]);
});
