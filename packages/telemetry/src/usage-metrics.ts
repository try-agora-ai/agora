import { metrics } from "@opentelemetry/api";
import { ATTR_AGORA_USAGE_KNOWN, ATTR_AGORA_USAGE_SOURCE, METRIC_BILLING_USAGE_EVENTS } from "./names.ts";

/** #1321 (ADR-0148): one usage event recorded, by what used and whether its usage is known. */
export function recordUsageEvent(source: "run", usageKnown: boolean): void {
  metrics
    .getMeter("@agora/telemetry")
    .createCounter(METRIC_BILLING_USAGE_EVENTS, { unit: "{event}" })
    .add(1, { [ATTR_AGORA_USAGE_SOURCE]: source, [ATTR_AGORA_USAGE_KNOWN]: usageKnown });
}
