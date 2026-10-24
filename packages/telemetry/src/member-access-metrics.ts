import { type Counter, metrics } from "@opentelemetry/api";
import { METRIC_ROOM_MEMBER_REINSTATED, METRIC_ROOM_MEMBER_SUSPENDED } from "./names.ts";

let suspensions: Counter | undefined;
let returns: Counter | undefined;

/**
 * Counts the members suspended in Rooms and those back in them (#304), by a revoke, a grant or the reconciliation.
 * Without attributes: the Room, the person and the workspace are in the log line of each (ADR-0014). The provider
 * that exports them is registered by `startTelemetry`.
 */
export function recordMemberAccessChanges(changes: { suspended: number; reinstated: number }): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  const meter = metrics.getMeter("@agora/telemetry");
  suspensions ??= meter.createCounter(METRIC_ROOM_MEMBER_SUSPENDED, {
    unit: "{member}",
    description: "Members suspended in Rooms for lacking access to a Collection they require",
  });
  returns ??= meter.createCounter(METRIC_ROOM_MEMBER_REINSTATED, {
    unit: "{member}",
    description: "Suspended members back in Rooms once they read all the Collections they require",
  });
  if (changes.suspended > 0) suspensions.add(changes.suspended);
  if (changes.reinstated > 0) returns.add(changes.reinstated);
}
