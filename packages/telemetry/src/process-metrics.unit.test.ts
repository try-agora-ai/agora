import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { METRIC_PROCESS_UP } from "./names.ts";
import { observeProcessUp } from "./process-metrics.ts";

// #1078: the heartbeat the absence alerts read. A counter only shows after its first event, so an idle process and a
// dead one look the same without it.

class TestReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

async function points(reader: TestReader) {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === METRIC_PROCESS_UP)
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
}

it("reports the process as up at every collection, before anything else was recorded", async () => {
  const reader = new TestReader();
  observeProcessUp(new MeterProvider({ readers: [reader] }));

  expect(await points(reader)).toEqual([{ attributes: {}, value: 1 }]);
  expect(await points(reader)).toEqual([{ attributes: {}, value: 1 }]);
});
