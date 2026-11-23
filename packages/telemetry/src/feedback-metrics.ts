import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_FEEDBACK_KIND, METRIC_FEEDBACK_SENT_COUNT } from "./names.ts";

let sent: Counter | undefined;

/**
 * Counts a feedback the team's address accepted (#1232) by its kind. Nothing else: not the text, the person nor the
 * workspace (ADR-0014).
 */
export function recordFeedbackSent(kind: "problem" | "idea" | "other"): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  sent ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_FEEDBACK_SENT_COUNT, {
    unit: "{feedback}",
    description: "Feedbacks people sent the Agora team, by kind",
  });
  sent.add(1, { [ATTR_AGORA_FEEDBACK_KIND]: kind });
}
