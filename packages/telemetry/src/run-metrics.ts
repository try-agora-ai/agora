import { metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_RUN_OUTCOME,
  ATTR_AGORA_RUN_STATUS,
  ATTR_AGORA_WORKSPACE_ID,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_TOKEN_TYPE,
  GEN_AI_TOKEN_TYPE_INPUT,
  GEN_AI_TOKEN_TYPE_OUTPUT,
  METRIC_RUN_COST,
  METRIC_RUN_COUNT,
  METRIC_RUN_DURATION,
  METRIC_RUN_TOKEN_USAGE,
  OUTCOME_NONE,
} from "./names.ts";
import { flushMetrics } from "./telemetry.ts";

// #22: the metrics of the runs. The provider that exports them is registered by `startTelemetry`.

/** A finished run as the metrics count it (#22): state, model and what it spent; never the conversation. */
type FinishedRun = {
  workspaceId: string;
  status: string;
  outcome: string | null;
  model: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
};

let runInstruments: ReturnType<typeof createRunInstruments> | undefined;

function createRunInstruments() {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  const meter = metrics.getMeter("@agora/telemetry");
  return {
    count: meter.createCounter(METRIC_RUN_COUNT, { unit: "{run}", description: "Runs finished, by final state" }),
    duration: meter.createHistogram(METRIC_RUN_DURATION, {
      unit: "s",
      description: "From when a run was asked for to its end",
    }),
    cost: meter.createHistogram(METRIC_RUN_COST, {
      unit: "USD",
      description: "Estimated cost of each run, the tokens priced by the model's table",
    }),
    tokens: meter.createHistogram(METRIC_RUN_TOKEN_USAGE, {
      unit: "{token}",
      description: "Tokens each run used, by type and model",
    }),
  };
}

/**
 * #1078: puts each failed outcome at 0 and exports it, as the worker starts and before it takes any run. A cumulative
 * counter whose first export is already at 3 shows no increase, so without the 0 already exported the first failures
 * after a deploy, every Run failing, would never alert. Waits for the export `timeoutMs` at most.
 */
export async function primeFailedRunCounts(outcomes: readonly string[], timeoutMs: number): Promise<void> {
  runInstruments ??= createRunInstruments();
  for (const outcome of outcomes)
    runInstruments.count.add(0, { [ATTR_AGORA_RUN_STATUS]: "failed", [ATTR_AGORA_RUN_OUTCOME]: outcome });
  await flushMetrics(timeoutMs);
}

/**
 * Counts a finished run (#22): by final state and outcome, its duration, its cost by workspace and model, and its
 * tokens by model. In memory until the reader exports them: a collector that is down never delays the run.
 */
export function recordFinishedRun(run: FinishedRun): void {
  runInstruments ??= createRunInstruments();
  const state = { [ATTR_AGORA_RUN_STATUS]: run.status, [ATTR_AGORA_RUN_OUTCOME]: run.outcome ?? OUTCOME_NONE };
  runInstruments.count.add(1, state);
  runInstruments.duration.record(run.durationMs / 1000, state);
  runInstruments.cost.record(run.costMicroUsd / 1_000_000, {
    [ATTR_AGORA_WORKSPACE_ID]: run.workspaceId,
    [ATTR_GEN_AI_REQUEST_MODEL]: run.model,
  });
  runInstruments.tokens.record(run.inputTokens, {
    [ATTR_GEN_AI_REQUEST_MODEL]: run.model,
    [ATTR_GEN_AI_TOKEN_TYPE]: GEN_AI_TOKEN_TYPE_INPUT,
  });
  runInstruments.tokens.record(run.outputTokens, {
    [ATTR_GEN_AI_REQUEST_MODEL]: run.model,
    [ATTR_GEN_AI_TOKEN_TYPE]: GEN_AI_TOKEN_TYPE_OUTPUT,
  });
}
