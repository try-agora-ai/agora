import { metrics, type UpDownCounter } from "@opentelemetry/api";
import { METRIC_LIBRARY_GRANT_ACTIVE } from "./names.ts";

// #245: the metrics of the Library. The provider that exports them is registered by `startTelemetry`.

let activeGrants: UpDownCounter | undefined;

/**
 * A grant given or revoked (#245) moves the count of active grants by one, without any attribute. Each process counts
 * what it changed since it started: the sum over the processes is the movement, and the absolute number per workspace
 * is in the log line of each change.
 */
export function recordGrantChange(change: "grant" | "revoke"): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  activeGrants ??= metrics.getMeter("@agora/telemetry").createUpDownCounter(METRIC_LIBRARY_GRANT_ACTIVE, {
    unit: "{grant}",
    description: "Access to Collections granted and not revoked",
  });
  activeGrants.add(change === "grant" ? 1 : -1);
}
