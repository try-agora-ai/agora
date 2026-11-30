import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_ACTION_STATUS,
  ATTR_AGORA_TOOL_OPERATION_SOURCE,
  ATTR_AGORA_TOOL_WRITE_APPROVED_BY,
  METRIC_TOOL_OPERATION_CLASSIFIED,
  METRIC_TOOL_WRITE_COUNT,
} from "./names.ts";

let writes: Counter | undefined;
let classified: Counter | undefined;

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

/**
 * ADR-0168: an approved write of a run's Tool that ended, by what let it run (a person, a standing rule, or the
 * agent's level) and how it ended (executed, failed, interrupted, not allowed).
 */
export function recordToolWrite(
  approvedBy: "person" | "rule" | "level",
  status: "executed" | "failed" | "interrupted" | "not_allowed",
): void {
  writes ??= meter().createCounter(METRIC_TOOL_WRITE_COUNT, {
    unit: "{write}",
    description: "Approved writes of the runs' Tools that ended, by what let them run and how they ended",
  });
  writes.add(1, { [ATTR_AGORA_TOOL_WRITE_APPROVED_BY]: approvedBy, [ATTR_AGORA_ACTION_STATUS]: status });
}

/** ADR-0168: `count` operations of Tools classified, by where the class came from. Nothing when none were. */
export function recordOperationsClassified(source: "annotation" | "verb" | "judge", count: number): void {
  if (count === 0) return;
  classified ??= meter().createCounter(METRIC_TOOL_OPERATION_CLASSIFIED, {
    unit: "{operation}",
    description: "Operations of the Tools classified, by source: the server's annotation, the verb or the judge",
  });
  classified.add(count, { [ATTR_AGORA_TOOL_OPERATION_SOURCE]: source });
}
