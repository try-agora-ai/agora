import { type Counter, type Histogram, metrics } from "@opentelemetry/api";
import { ATTR_GEN_AI_REQUEST_MODEL, METRIC_RUN_CONTEXT_CUT, METRIC_RUN_TOOLS_LOADED_COUNT } from "./names.ts";

let cuts: Counter | undefined;
let loads: Histogram | undefined;

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

/**
 * #984: a run sent `model` a conversation cut to its budget, counted by the model's id. Nothing else: not the
 * workspace, the Room, the run nor how much was left out.
 */
export function recordContextCut(model: string): void {
  cuts ??= meter().createCounter(METRIC_RUN_CONTEXT_CUT, {
    unit: "{call}",
    description: "Calls of runs whose conversation was cut to the model's budget, by model",
  });
  cuts.add(1, { [ATTR_GEN_AI_REQUEST_MODEL]: model });
}

/**
 * #1403 (ADR-0167): how many deferred tools a run loaded, by the model's id, recorded when an attempt of generation that
 * had deferred tools ends without a pause (a pause and its resume add up), none loaded included. A retried attempt is
 * recorded again, and a run stopped while it waits for an approval is not. Never the tools' names, the workspace, the
 * Room nor the run.
 */
export function recordToolsLoaded(model: string, count: number): void {
  loads ??= meter().createHistogram(METRIC_RUN_TOOLS_LOADED_COUNT, {
    unit: "{tool}",
    description: "Deferred tools loaded by an attempt of generation of a run that ended without a pause, by model",
    advice: { explicitBucketBoundaries: [0, 1, 2, 5, 10, 20, 50, 100] },
  });
  loads.record(count, { [ATTR_GEN_AI_REQUEST_MODEL]: model });
}
