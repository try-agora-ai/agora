import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordAccessRequest } from "./access-request-metrics.ts";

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

// fails if: a request of access is not counted by result, or the count carries anything else, such as the Room, the
// person or the workspace (ADR-0014)
it("each request of access is counted by result, and by nothing else", async () => {
  recordAccessRequest("ok");
  recordAccessRequest("ok");
  recordAccessRequest("resent");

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
    { name: "agora.room.access_request.count", attributes: { "agora.access_request.result": "ok" }, value: 2 },
    { name: "agora.room.access_request.count", attributes: { "agora.access_request.result": "resent" }, value: 1 },
  ]);
});
