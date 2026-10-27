import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_RUN_STOPPED_FROM, METRIC_RUN_STOP_COUNT } from "./names.ts";

let stops: Counter | undefined;

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

/**
 * #387: an active member of a Room stopped a run, counted by the state it was in: `queued` (removed from the queue),
 * `working` or `awaiting_approval`. Nothing else: not the workspace, the Room, the run nor who stopped it.
 */
export function recordRunStop(stoppedFrom: "queued" | "working" | "awaiting_approval"): void {
  stops ??= meter().createCounter(METRIC_RUN_STOP_COUNT, {
    unit: "{run}",
    description: "Runs a person stopped or removed from the queue, by the state they were in",
  });
  stops.add(1, { [ATTR_AGORA_RUN_STOPPED_FROM]: stoppedFrom });
}
