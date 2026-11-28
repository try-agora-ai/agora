import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordContextCut, recordToolsLoaded } from "./context-metrics.ts";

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

// fails if: the tools a reply loaded are not measured once per reply, by model only, or a reply with nothing loaded is
// left out of the distribution (#1403, ADR-0167, ADR-0014)
it("the tools each reply loaded are a distribution by model, with nothing else", async () => {
  recordToolsLoaded("gpt-6-luna", 3);
  recordToolsLoaded("gpt-6-luna", 0);

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.run.tools.loaded.count")
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        unit: metric.descriptor.unit,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toMatchObject([
    {
      unit: "{tool}",
      attributes: { "gen_ai.request.model": "gpt-6-luna" },
      value: { count: 2, sum: 3, min: 0, max: 3 },
    },
  ]);
});
