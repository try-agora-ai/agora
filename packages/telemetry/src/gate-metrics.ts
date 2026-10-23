import { type Counter, metrics, trace } from "@opentelemetry/api";
import { ATTR_AGORA_GATE_DECISION, ATTR_AGORA_GATE_REDO_COUNT, METRIC_GATE_DECISION_COUNT } from "./names.ts";

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

let decisions: Counter | undefined;

/**
 * #305: the gate decided on a run's post: the reply entered the Room (`released`), or the Room's permissions changed
 * and the run generates it again (`redone`). On the span of the post, with the redos the run had made before it, and
 * counted by decision.
 */
export function markGateDecision(gate: { decision: "released" | "redone"; redoCount: number }): void {
  trace.getActiveSpan()?.setAttributes({
    [ATTR_AGORA_GATE_DECISION]: gate.decision,
    [ATTR_AGORA_GATE_REDO_COUNT]: gate.redoCount,
  });
  decisions ??= meter().createCounter(METRIC_GATE_DECISION_COUNT, {
    unit: "{decision}",
    description: "Decisions of the Room Output Gate on the runs' posts, by decision",
  });
  decisions.add(1, { [ATTR_AGORA_GATE_DECISION]: gate.decision });
}
