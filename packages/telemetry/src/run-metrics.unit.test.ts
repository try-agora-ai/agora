import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordFinishedRun } from "./run-metrics.ts";

// #22: the metrics of the runs: by final state, their duration, their cost by run and by workspace, tokens by model.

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
    const points: Array<{ attributes: unknown; value: unknown }> = [];
    for (const point of metric.dataPoints) {
      const value: unknown = point.value;
      points.push({
        attributes: point.attributes,
        value: typeof value === "number" ? value : Reflect.get(Object(value), "sum"),
      });
    }
    byName[metric.descriptor.name] = points;
  }
  return byName;
}

const finished = {
  workspaceId: "workspace_0199e5c2-7f3a-7b4c-8d5e-000000000001",
  status: "done",
  outcome: "posted",
  model: "gpt-4.1",
  durationMs: 2500,
  activeMs: 1500,
  steps: 2,
  inputTokens: 3000,
  outputTokens: 500,
  costMicroUsd: 7000,
} as const;

// fails if: a finished run is not counted by its state and outcome, its duration is not in seconds, its cost is not
// in dollars by workspace and model, or its tokens are not by type and model
it("a finished run is counted by state, with its duration, its cost by workspace and its tokens by model", async () => {
  recordFinishedRun(finished);
  recordFinishedRun({ ...finished, status: "failed", outcome: "model_refused", inputTokens: 0, outputTokens: 0 });

  const by = { "agora.run.status": "done", "agora.run.outcome": "posted" };
  expect(await collected()).toEqual({
    "agora.run.count": [
      { attributes: by, value: 1 },
      { attributes: { "agora.run.status": "failed", "agora.run.outcome": "model_refused" }, value: 1 },
    ],
    "agora.run.duration": [
      { attributes: by, value: 2.5 },
      { attributes: { "agora.run.status": "failed", "agora.run.outcome": "model_refused" }, value: 2.5 },
    ],
    "agora.run.cost": [
      {
        attributes: { "agora.workspace.id": finished.workspaceId, "gen_ai.request.model": "gpt-4.1" },
        value: 0.014,
      },
    ],
    "agora.run.token.usage": [
      { attributes: { "gen_ai.request.model": "gpt-4.1", "gen_ai.token.type": "input" }, value: 3000 },
      { attributes: { "gen_ai.request.model": "gpt-4.1", "gen_ai.token.type": "output" }, value: 500 },
    ],
  });
});
