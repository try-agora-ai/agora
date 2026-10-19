import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordRoomCollectionChange } from "./room-collection-metrics.ts";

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

// fails if: a link or an unlink is not counted by change and result, or the count carries anything else, such as the
// Room, the Collection or the workspace (ADR-0014)
it("each link and unlink of a Collection is counted by change and result, and by nothing else", async () => {
  recordRoomCollectionChange("link", "ok");
  recordRoomCollectionChange("link", "ok");
  recordRoomCollectionChange("link", "not_room_admin");
  recordRoomCollectionChange("unlink", "ok");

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
    {
      name: "agora.library.room_collection.change",
      attributes: { "agora.room_collection.change": "link", "agora.room_collection.result": "ok" },
      value: 2,
    },
    {
      name: "agora.library.room_collection.change",
      attributes: { "agora.room_collection.change": "link", "agora.room_collection.result": "not_room_admin" },
      value: 1,
    },
    {
      name: "agora.library.room_collection.change",
      attributes: { "agora.room_collection.change": "unlink", "agora.room_collection.result": "ok" },
      value: 1,
    },
  ]);
});
