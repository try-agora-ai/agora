import { expect, it } from "vitest";
import { METRIC_RUN_COUNT } from "./names.ts";
import { primeFailedRunCounts, recordFinishedRun } from "./run-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

// #1078: a cumulative counter first exported at 3 shows no increase, so the failures before the first export after a
// deploy must start from a 0 the collector already saw.

it("puts each failed outcome at 0 before any run finished, and counts from there", async () => {
  const metric = recordMetricsInMemory();
  primeFailedRunCounts(["model_refused", "timeout"]);

  const failed = (outcome: string) => ({ "agora.run.status": "failed", "agora.run.outcome": outcome });
  expect((await metric(METRIC_RUN_COUNT))[0]?.points).toEqual([
    { attributes: failed("model_refused"), value: 0 },
    { attributes: failed("timeout"), value: 0 },
  ]);

  recordFinishedRun({
    workspaceId: "workspace_0199e5c2-7f3a-7b4c-8d5e-000000000001",
    status: "failed",
    outcome: "model_refused",
    model: "gpt-4.1",
    durationMs: 1000,
    inputTokens: 0,
    outputTokens: 0,
    costMicroUsd: 0,
  });
  expect((await metric(METRIC_RUN_COUNT))[0]?.points).toContainEqual({ attributes: failed("model_refused"), value: 1 });
});
