import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_GEN_AI_REQUEST_MODEL, METRIC_RUN_CONTEXT_CUT } from "./names.ts";

let cuts: Counter | undefined;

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
