import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import {
  recordConnectionReconnect,
  recordGrantChange,
  recordLibraryRemoval,
  recordLibraryUnavailable,
  recordLibraryUpload,
} from "./library-metrics.ts";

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

// fails if: a grant or a revocation does not move the count of active grants, or the count carries an attribute (a
// workspace's id would be one per workspace, ADR-0014)
it("each grant adds one to the active grants and each revocation takes one, without any attribute", async () => {
  recordGrantChange("grant");
  recordGrantChange("grant");
  recordGrantChange("grant");
  recordGrantChange("revoke");

  const { resourceMetrics } = await reader.collect();
  const exported = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .map((metric) => ({
      name: metric.descriptor.name,
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(exported).toEqual([
    { name: "agora.library.grant.active", unit: "{grant}", points: [{ attributes: {}, value: 2 }] },
  ]);
});

// fails if: a file sent is not counted by its outcome, or the count carries anything but the outcome (ADR-0014)
it("each file sent to the Library is counted by its outcome, and by nothing else", async () => {
  recordLibraryUpload("accepted");
  recordLibraryUpload("accepted");
  recordLibraryUpload("forbidden");
  recordLibraryUpload("file_too_large");

  const { resourceMetrics } = await reader.collect();
  const uploads = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.library.upload.count")
    .map((metric) => ({
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(uploads).toEqual([
    {
      unit: "{file}",
      points: [
        { attributes: { "agora.library.upload.outcome": "accepted" }, value: 2 },
        { attributes: { "agora.library.upload.outcome": "forbidden" }, value: 1 },
        { attributes: { "agora.library.upload.outcome": "file_too_large" }, value: 1 },
      ],
    },
  ]);
});

// fails if: a reconnection of a Connection is not counted by provider and outcome, or the count carries anything else,
// such as a workspace or a Connection (ADR-0014)
it("each reconnection of a Connection is counted by provider and outcome, and by nothing else", async () => {
  recordConnectionReconnect("notion", "reconnected");
  recordConnectionReconnect("notion", "reconnect_other_workspace");
  recordConnectionReconnect("google_drive", "reconnected");
  recordConnectionReconnect("notion", "reconnected");

  const { resourceMetrics } = await reader.collect();
  const reconnects = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.library.connection.reconnect.count")
    .map((metric) => ({
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(reconnects).toEqual([
    {
      unit: "{reconnection}",
      points: [
        {
          attributes: { "agora.connection.provider": "notion", "agora.connection.reconnect.outcome": "reconnected" },
          value: 2,
        },
        {
          attributes: {
            "agora.connection.provider": "notion",
            "agora.connection.reconnect.outcome": "reconnect_other_workspace",
          },
          value: 1,
        },
        {
          attributes: {
            "agora.connection.provider": "google_drive",
            "agora.connection.reconnect.outcome": "reconnected",
          },
          value: 1,
        },
      ],
    },
  ]);
});

// fails if: a removal is not counted by what was removed and its outcome, or the count carries anything else (#316,
// ADR-0014)
it("each removal from the Library is counted by what was removed and its outcome, and by nothing else", async () => {
  recordLibraryRemoval("file", "removed");
  recordLibraryRemoval("file", "removed");
  recordLibraryRemoval("connection", "source_in_use");

  const { resourceMetrics } = await reader.collect();
  const removals = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.library.removal.count")
    .map((metric) => ({
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(removals).toEqual([
    {
      unit: "{removal}",
      points: [
        {
          attributes: { "agora.library.removal.target": "file", "agora.library.removal.outcome": "removed" },
          value: 2,
        },
        {
          attributes: {
            "agora.library.removal.target": "connection",
            "agora.library.removal.outcome": "source_in_use",
          },
          value: 1,
        },
      ],
    },
  ]);
});

// fails if: a service of the Library found down is not counted by which one, or the count carries anything of the
// request (#652, ADR-0014)
it("each answer that the Library is unavailable is counted by the service that was down, and by nothing else", async () => {
  recordLibraryUnavailable("core");
  recordLibraryUnavailable("core");
  recordLibraryUnavailable("connectors");

  const { resourceMetrics } = await reader.collect();
  const unavailable = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === "agora.library.unavailable.count")
    .map((metric) => ({
      unit: metric.descriptor.unit,
      points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    }));
  expect(unavailable).toEqual([
    {
      unit: "{request}",
      points: [
        { attributes: { "agora.library.service": "core" }, value: 2 },
        { attributes: { "agora.library.service": "connectors" }, value: 1 },
      ],
    },
  ]);
});
