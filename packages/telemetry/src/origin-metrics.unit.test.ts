import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordOriginRefusal } from "./origin-metrics.ts";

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

// fails if: a refusal for the origin is not counted by its reason, or the count carries anything else, such as the
// origin sent, the route or the person (#322)
it("each change refused for its origin is counted by reason, and by nothing else", async () => {
  recordOriginRefusal("untrusted");
  recordOriginRefusal("untrusted");
  recordOriginRefusal("missing");
  recordOriginRefusal("null");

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
    { name: "agora.http.origin.refusal", attributes: { "agora.origin.refusal_reason": "untrusted" }, value: 2 },
    { name: "agora.http.origin.refusal", attributes: { "agora.origin.refusal_reason": "missing" }, value: 1 },
    { name: "agora.http.origin.refusal", attributes: { "agora.origin.refusal_reason": "null" }, value: 1 },
  ]);
});
