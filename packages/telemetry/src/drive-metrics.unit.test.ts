import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordDriveCall, recordDriveCycleLag } from "./drive-metrics.ts";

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

// fails if: a cycle's lag is not recorded, is recorded in milliseconds instead of seconds, or carries an attribute that
// could name a workspace (#254)
it("each cycle's lag behind Drive is recorded in seconds, with no attribute", async () => {
  recordDriveCycleLag(300_000);
  recordDriveCycleLag(420_000);

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.drive.cycle.lag")
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        unit: metric.descriptor.unit,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toMatchObject([{ unit: "s", attributes: {}, value: { count: 2, sum: 720, min: 300, max: 420 } }]);
});
