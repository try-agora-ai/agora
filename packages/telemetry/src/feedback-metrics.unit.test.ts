import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordFeedbackSent } from "./feedback-metrics.ts";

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

// fails if: a feedback sent is not counted by kind, or the count carries anything else, such as the text, the person
// or the workspace (ADR-0014)
it("each feedback sent is counted by kind, and by nothing else", async () => {
  recordFeedbackSent("problem");
  recordFeedbackSent("problem");
  recordFeedbackSent("idea");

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
    { name: "agora.feedback.sent.count", attributes: { "agora.feedback.kind": "problem" }, value: 2 },
    { name: "agora.feedback.sent.count", attributes: { "agora.feedback.kind": "idea" }, value: 1 },
  ]);
});
