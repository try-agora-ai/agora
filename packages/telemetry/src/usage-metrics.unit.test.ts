import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordUsageEvent } from "./usage-metrics.ts";

class Reader extends MetricReader {
  protected override onForceFlush() {
    return Promise.resolve();
  }
  protected override onShutdown() {
    return Promise.resolve();
  }
}
const reader = new Reader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

// fails if: usage events are not counted, or their metric carries anything beyond the source and whether it is known
it("counts usage events by source and by known usage", async () => {
  recordUsageEvent("run", true);
  recordUsageEvent("run", true);
  recordUsageEvent("run", false);
  recordUsageEvent("memory", true);
  const { resourceMetrics } = await reader.collect();
  const recorded = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
  expect(
    recorded.map((metric) => ({
      name: metric.descriptor.name,
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    })),
  ).toEqual([
    {
      name: "agora.billing.usage_events",
      unit: "{event}",
      points: [
        { attributes: { "agora.usage.source": "run", "agora.usage.known": true }, value: 2 },
        { attributes: { "agora.usage.source": "run", "agora.usage.known": false }, value: 1 },
        // #1338: a call to the model outside a Run, counted by its own source.
        { attributes: { "agora.usage.source": "memory", "agora.usage.known": true }, value: 1 },
      ],
    },
  ]);
});
