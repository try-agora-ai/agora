import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordNotionCall } from "./notion-metrics.ts";

// #251: the calls the Connectors make to Notion, by result only.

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

// fails if: a call to Notion is not counted, or is counted without its result
it("each call to Notion is counted by its result", async () => {
  recordNotionCall("ok");
  recordNotionCall("ok");
  recordNotionCall("rate_limited");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.notion.calls")
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
  expect(points).toEqual([
    { attributes: { "agora.notion.result": "ok" }, value: 2 },
    { attributes: { "agora.notion.result": "rate_limited" }, value: 1 },
  ]);
});
