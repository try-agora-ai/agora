import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordUpsertEnd } from "./upsert-metrics.ts";

// #244: the metrics of the upsert queue: upserts by how they ended, their attempts and their time in the queue.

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

/** Each metric collected, by name, with its points as attributes and value (the sum, for a histogram). */
async function collected(): Promise<Record<string, Array<{ attributes: unknown; value: unknown }>>> {
  const { resourceMetrics } = await reader.collect();
  const byName: Record<string, Array<{ attributes: unknown; value: unknown }>> = {};
  for (const metric of resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics)) {
    byName[metric.descriptor.name] = metric.dataPoints.map((point) => {
      const value: unknown = point.value;
      return {
        attributes: point.attributes,
        value: typeof value === "number" ? value : Reflect.get(Object(value), "sum"),
      };
    });
  }
  return byName;
}

// fails if: an upsert is not counted by how it ended, its attempts are not recorded, or its time in the queue is not in
// seconds
it("an upsert that ended is counted by its status, with its attempts and its time in the queue", async () => {
  recordUpsertEnd({ status: "indexed", attempts: 3, queueMs: 1500 });
  recordUpsertEnd({ status: "failed", attempts: 10, queueMs: 500 });

  expect(await collected()).toEqual({
    "agora.upsert.count": [
      { attributes: { "agora.upsert.status": "indexed" }, value: 1 },
      { attributes: { "agora.upsert.status": "failed" }, value: 1 },
    ],
    "agora.upsert.attempts": [
      { attributes: { "agora.upsert.status": "indexed" }, value: 3 },
      { attributes: { "agora.upsert.status": "failed" }, value: 10 },
    ],
    "agora.upsert.queue.duration": [
      { attributes: { "agora.upsert.status": "indexed" }, value: 1.5 },
      { attributes: { "agora.upsert.status": "failed" }, value: 0.5 },
    ],
  });
});
