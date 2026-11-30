import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordOperationsClassified, recordToolWrite } from "./tool-access-metrics.ts";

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

// fails if: a write is not counted by what let it run, an operation classified not by its source, an empty batch
// counts, or either carries anything else: the workspace, the Tool, the operation (ADR-0168)
it("writes count by what let them run and classified operations by source, with nothing else", async () => {
  recordToolWrite("level");
  recordToolWrite("level");
  recordToolWrite("person");
  recordOperationsClassified("judge", 3);
  recordOperationsClassified("verb", 0);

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
    { name: "agora.tool.write.count", attributes: { "agora.tool.write.approved_by": "level" }, value: 2 },
    { name: "agora.tool.write.count", attributes: { "agora.tool.write.approved_by": "person" }, value: 1 },
    { name: "agora.tool.operation.classified", attributes: { "agora.tool.operation.source": "judge" }, value: 3 },
  ]);
});
