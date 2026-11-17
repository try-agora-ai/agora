import { emptyResource } from "@opentelemetry/resources";
import { NoopSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it } from "vitest";
import { METRIC_RUN_COUNT } from "./names.ts";
import { primeFailedRunCounts } from "./run-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

// #1078: a cumulative counter first exported at 3 shows no increase, so the zero of each failed outcome must reach the
// collector before the worker takes a run: the export happens inside the prime, never left to the next minute.

afterEach(() => {
  globalThis.agoraTelemetry = undefined;
});

const failed = (outcome: string) => ({ "agora.run.status": "failed", "agora.run.outcome": outcome });

it("exports each failed outcome at 0 before it returns", async () => {
  const metric = recordMetricsInMemory();
  const exported: unknown[] = [];
  globalThis.agoraTelemetry = {
    processor: new NoopSpanProcessor(),
    resource: emptyResource(),
    shutdown: async () => undefined,
    flushMetrics: async () => exported.push((await metric(METRIC_RUN_COUNT))[0]?.points),
  };

  await primeFailedRunCounts(["model_refused", "timeout"], 1_000);

  expect(exported).toEqual([
    [
      { attributes: failed("model_refused"), value: 0 },
      { attributes: failed("timeout"), value: 0 },
    ],
  ]);
});

it("does not wait past its deadline for a collector that never answers", async () => {
  recordMetricsInMemory();
  globalThis.agoraTelemetry = {
    processor: new NoopSpanProcessor(),
    resource: emptyResource(),
    shutdown: async () => undefined,
    flushMetrics: () => new Promise(() => undefined),
  };

  const started = Date.now();
  await primeFailedRunCounts(["model_refused"], 50);

  expect(Date.now() - started).toBeLessThan(1_000);
});
