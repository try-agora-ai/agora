import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_PLAN_STATUS, ATTR_AGORA_PLAN_TRANSITION_SOURCE, METRIC_PLAN_TRANSITION_COUNT } from "./names.ts";

// ADR-0152: each change of a workspace plan's status or plan, by who made it and the status it reached.

let transitions: Counter | undefined;

/**
 * One transition of a workspace's plan: `source` is `stripe`, `operator` or `system` (the grace sweep), `status` the
 * status reached. No workspace, plan owner nor amount (ADR-0014).
 */
export function recordPlanTransition(source: string, status: string): void {
  transitions ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_PLAN_TRANSITION_COUNT, {
    unit: "{transition}",
    description: "Workspace plan transitions, by source and status reached",
  });
  transitions.add(1, { [ATTR_AGORA_PLAN_TRANSITION_SOURCE]: source, [ATTR_AGORA_PLAN_STATUS]: status });
}
