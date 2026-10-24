import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_ACCESS_REQUEST_RESULT, METRIC_ROOM_ACCESS_REQUEST_COUNT } from "./names.ts";

let requests: Counter | undefined;

/**
 * Counts a request of access to the Owners (#303) by its result: `ok`, `resent` for a resend that emailed nobody, or
 * the code of the refusal. Nothing else: not the Room, the person nor the workspace (ADR-0014).
 */
export function recordAccessRequest(result: string): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  requests ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_ROOM_ACCESS_REQUEST_COUNT, {
    unit: "{request}",
    description: "Requests of access to the Collections of a Room sent to the Owners, by result",
  });
  requests.add(1, { [ATTR_AGORA_ACCESS_REQUEST_RESULT]: result });
}
