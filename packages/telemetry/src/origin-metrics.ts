import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_ORIGIN_REFUSAL_REASON, METRIC_HTTP_ORIGIN_REFUSAL } from "./names.ts";

let refusals: Counter | undefined;

/**
 * Counts a change the API refused for its origin (#322, ADR-0055), by reason: `missing`, `null` or `untrusted`. The
 * provider that exports it is registered by `startTelemetry`.
 */
export function recordOriginRefusal(reason: "missing" | "null" | "untrusted"): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  refusals ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_HTTP_ORIGIN_REFUSAL, {
    unit: "{request}",
    description: "Changes carrying a cookie refused because they did not come from the app's origin, by reason",
  });
  refusals.add(1, { [ATTR_AGORA_ORIGIN_REFUSAL_REASON]: reason });
}
