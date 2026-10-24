import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordSyncDelayed } from "./sync-metrics.ts";

// #317: the syncs of the Connectors delayed by a failure that may resolve itself, by provider and reason only.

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

// fails if: a sync that becomes delayed is not counted, or is counted without its provider or its reason
it("each sync that becomes delayed is counted by its provider and its reason", async () => {
  recordSyncDelayed("notion", "notion_unavailable");
  recordSyncDelayed("notion", "notion_unavailable");
  recordSyncDelayed("google_drive", "core_unavailable");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.connectors.sync.delayed")
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
  expect(points).toEqual([
    {
      attributes: { "agora.connectors.provider": "notion", "agora.connectors.delay_reason": "notion_unavailable" },
      value: 2,
    },
    {
      attributes: { "agora.connectors.provider": "google_drive", "agora.connectors.delay_reason": "core_unavailable" },
      value: 1,
    },
  ]);
});
