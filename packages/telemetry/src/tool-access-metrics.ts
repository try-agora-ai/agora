import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_TOOL_OPERATION_SOURCE,
  ATTR_AGORA_TOOL_WRITE_APPROVED_BY,
  METRIC_TOOL_OPERATION_CLASSIFIED,
  METRIC_TOOL_WRITE_COUNT,
} from "./names.ts";

let writes: Counter | undefined;
let classified: Counter | undefined;

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

/** ADR-0168: a write of a run's Tool, by what let it run: a person asked, a standing rule, or the agent's level. */
export function recordToolWrite(approvedBy: "person" | "rule" | "level"): void {
  writes ??= meter().createCounter(METRIC_TOOL_WRITE_COUNT, {
    unit: "{write}",
    description: "Writes of the runs' Tools, by what let them run: a person, a rule or the agent's level",
  });
  writes.add(1, { [ATTR_AGORA_TOOL_WRITE_APPROVED_BY]: approvedBy });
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
