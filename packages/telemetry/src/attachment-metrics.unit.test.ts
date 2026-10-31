import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordAttachmentUpload } from "./attachment-metrics.ts";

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

// fails if: a file sent with a message is not counted by its outcome, or the count carries anything else (ADR-0014)
it("each file sent with a message is counted by its outcome, and by nothing else", async () => {
  recordAttachmentUpload("accepted");
  recordAttachmentUpload("accepted");
  recordAttachmentUpload("file_too_large");

  const { resourceMetrics } = await reader.collect();
  expect(resourceMetrics.scopeMetrics.map((scope) => scope.scope.name)).toEqual(["@agora/telemetry"]);
  const uploads = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .map((metric) => ({
      name: metric.descriptor.name,
      unit: metric.descriptor.unit,
      description: metric.descriptor.description,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(uploads).toEqual([
    {
      name: "agora.room.attachment.upload.count",
      unit: "{file}",
      description: "Files sent with the Rooms' messages, by outcome",
      points: [
        { attributes: { "agora.room.attachment.upload.outcome": "accepted" }, value: 2 },
        { attributes: { "agora.room.attachment.upload.outcome": "file_too_large" }, value: 1 },
      ],
    },
  ]);
});
