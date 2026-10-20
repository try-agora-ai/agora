import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordDriveCall } from "./drive-metrics.ts";

// #253: the calls the Connectors make to Google Drive and to the Sheets API, by API and result only.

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

// fails if: a call to Drive or to the Sheets API is not counted, or is counted without its API or its result
it("each call to Google is counted by its API and its result", async () => {
  recordDriveCall("drive", "ok");
  recordDriveCall("drive", "ok");
  recordDriveCall("sheets", "rate_limited");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.drive.calls")
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
  expect(points).toEqual([
    { attributes: { "agora.drive.api": "drive", "agora.drive.result": "ok" }, value: 2 },
    { attributes: { "agora.drive.api": "sheets", "agora.drive.result": "rate_limited" }, value: 1 },
  ]);
});
