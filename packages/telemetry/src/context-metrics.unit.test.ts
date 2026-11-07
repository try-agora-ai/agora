import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordContextCut } from "./context-metrics.ts";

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

// fails if: a cut conversation is not counted by its model, or the count carries anything else (#984, ADR-0014)
it("cut conversations count by model, with nothing else", async () => {
  recordContextCut("gpt-5");
  recordContextCut("gpt-5");
  recordContextCut("gpt-4.1");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        unit: metric.descriptor.unit,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toEqual([
    { name: "agora.run.context.cut", unit: "{call}", attributes: { "gen_ai.request.model": "gpt-5" }, value: 2 },
    { name: "agora.run.context.cut", unit: "{call}", attributes: { "gen_ai.request.model": "gpt-4.1" }, value: 1 },
  ]);
});
