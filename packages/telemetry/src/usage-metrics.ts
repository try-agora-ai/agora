import { metrics } from "@opentelemetry/api";
import { ATTR_AGORA_USAGE_KNOWN, ATTR_AGORA_USAGE_SOURCE, METRIC_BILLING_USAGE_EVENTS } from "./names.ts";

/**
 * #1321 (ADR-0148): one usage event recorded, by what used and whether its usage is known; #1338, the calls to the model
 * outside a Run too; #1339, a call's minutes.
 */
export function recordUsageEvent(
  source:
    | "run"
    | "memory"
    | "turn_judge"
    | "tool_judge"
    | "call_notes"
    | "output_checker"
    | "assist"
    | "call_transcription"
    | "call_voice"
    | "call_session"
    | "meeting",
  usageKnown: boolean,
): void {
  metrics
    .getMeter("@agora/telemetry")
    .createCounter(METRIC_BILLING_USAGE_EVENTS, { unit: "{event}" })
    .add(1, { [ATTR_AGORA_USAGE_SOURCE]: source, [ATTR_AGORA_USAGE_KNOWN]: usageKnown });
}
