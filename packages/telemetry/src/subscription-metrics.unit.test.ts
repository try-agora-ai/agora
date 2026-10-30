import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordSubscriptionRefresh } from "./subscription-metrics.ts";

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

// fails if: refreshes disappear or their metric carries anything beyond provider and result
it("counts subscription refreshes by provider and result", async () => {
  recordSubscriptionRefresh("anthropic", "ok");
  recordSubscriptionRefresh("openai-codex", "error");
  const { resourceMetrics } = await reader.collect();
  expect(resourceMetrics.scopeMetrics.map((scope) => scope.scope.name)).toEqual(["@agora/telemetry"]);
  const metrics = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
  expect(
    metrics.map((metric) => ({
      name: metric.descriptor.name,
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    })),
  ).toEqual([
    {
      name: "agora.subscription.credentials.refreshes",
      unit: "{refresh}",
      points: [
        { attributes: { "gen_ai.provider.name": "anthropic", "agora.credentials.refresh.result": "ok" }, value: 1 },
        {
          attributes: { "gen_ai.provider.name": "openai-codex", "agora.credentials.refresh.result": "error" },
          value: 1,
        },
      ],
    },
  ]);
});
