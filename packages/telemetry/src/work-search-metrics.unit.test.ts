import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordWorkSearch } from "./work-search-metrics.ts";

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

// fails if: a search of Work is not counted by whether it found something, or the count carries anything else, such
// as what was searched (#651, ADR-0014)
it("each search of Work is counted by whether it found something, and by nothing else", async () => {
  recordWorkSearch(true);
  recordWorkSearch(true);
  recordWorkSearch(false);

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
    { name: "agora.work.search.count", attributes: { "agora.work_search.result": "found" }, value: 2 },
    { name: "agora.work.search.count", attributes: { "agora.work_search.result": "empty" }, value: 1 },
  ]);
});
