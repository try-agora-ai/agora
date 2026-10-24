import { type Counter, metrics, trace } from "@opentelemetry/api";
import {
  ATTR_AGORA_GATE_DECISION,
  ATTR_AGORA_GATE_REASON,
  ATTR_AGORA_GATE_REDO_COUNT,
  ATTR_GEN_AI_TOOL_NAME,
  METRIC_GATE_DECISION_COUNT,
  METRIC_GATE_TOOL_RESULT_DROPPED,
} from "./names.ts";

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

let decisions: Counter | undefined;
let droppedResults: Counter | undefined;

/**
 * #305: the gate decided on a run's post: the reply entered the Room (`released`), or the Room's permissions changed
 * and the run generates it again (`redone`). On the span of the post, with the redos the run had made before it, and
 * counted by decision. #308: or the run ran out of redos and the gate held the reply (`held`); a redo and a hold say
 * why, on the span and in the count.
 */
export function markGateDecision(
  gate:
    | { decision: "released"; redoCount: number }
    | { decision: "redone" | "held"; redoCount: number; reason: "permissions_changed" | "citation_outside_room" },
): void {
  const reason = gate.decision === "released" ? {} : { [ATTR_AGORA_GATE_REASON]: gate.reason };
  trace.getActiveSpan()?.setAttributes({
    [ATTR_AGORA_GATE_DECISION]: gate.decision,
    [ATTR_AGORA_GATE_REDO_COUNT]: gate.redoCount,
    ...reason,
  });
  decisions ??= meter().createCounter(METRIC_GATE_DECISION_COUNT, {
    unit: "{decision}",
    description: "Decisions of the Room Output Gate on the runs' posts, by decision and reason",
  });
  decisions.add(1, { [ATTR_AGORA_GATE_DECISION]: gate.decision, ...reason });
}

/** #307, G2: counts the results of a run's tool call that the Room Output Gate left out, by tool. */
export function countDroppedToolResults(tool: string, dropped: number): void {
  if (dropped === 0) return;
  droppedResults ??= meter().createCounter(METRIC_GATE_TOOL_RESULT_DROPPED, {
    unit: "{result}",
    description:
      "Results of the runs' tool calls the Room Output Gate left out, no Collection of the Room covering them",
  });
  droppedResults.add(dropped, { [ATTR_GEN_AI_TOOL_NAME]: tool });
}
