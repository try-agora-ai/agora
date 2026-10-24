import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordUpsertEnd, recordUpsertLaunchRecovery } from "./upsert-metrics.ts";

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

// fails if: a round of the recovery of launches does not count what it launched and what stayed uncertain, or the
// upserts whose launch is unconfirmed are not measured by number and by the age of the oldest, in seconds (#325)
it("a round of the recovery counts its launches by result, and measures the unconfirmed launches left", async () => {
  recordUpsertLaunchRecovery({ launched: 2, uncertain: 1, unconfirmed: 4, oldestUnconfirmedMs: 90_000 });
  recordUpsertLaunchRecovery({ launched: 1, uncertain: 0, unconfirmed: 3, oldestUnconfirmedMs: 120_000 });

  expect(await collected()).toMatchObject({
    "agora.upsert.launch.recoveries": [
      { attributes: { "agora.upsert.launch.result": "launched" }, value: 3 },
      { attributes: { "agora.upsert.launch.result": "uncertain" }, value: 1 },
    ],
    "agora.upsert.launch.unconfirmed": [{ attributes: {}, value: 3 }],
    "agora.upsert.launch.unconfirmed.age": [{ attributes: {}, value: 120 }],
  });
});

// fails if: an upsert that failed for good is counted without the code of its reason (#325)
it("an upsert that failed is counted by the code of its reason", async () => {
  recordUpsertEnd({ status: "failed", failureCode: "core_unauthorized", attempts: 1, queueMs: 100 });

  expect((await collected())["agora.upsert.count"]).toContainEqual({
    attributes: { "agora.upsert.status": "failed", "agora.upsert.failure_code": "core_unauthorized" },
    value: 1,
  });
});
