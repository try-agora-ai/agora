import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_ATTENTION_KIND, METRIC_ATTENTION_SENT } from "./names.ts";

let sent: Counter | undefined;

/**
 * #388: the notices sent to people on their own channel, one per person told, by kind: `approval`, the pending
 * approvals of a Room changed, to each active member; `run_end`, the reply or the failure of a run, to who asked for
 * it. Nothing else: not the workspace (E10 of epic #4), the Room, the person nor anything of the request.
 */
export function recordAttentionSent(kind: "approval" | "run_end", people: number): void {
  if (people <= 0) return;
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  sent ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_ATTENTION_SENT, {
    unit: "{notice}",
    description: "Notices sent to people inside the product, by kind: approval or run_end",
  });
  sent.add(people, { [ATTR_AGORA_ATTENTION_KIND]: kind });
}
