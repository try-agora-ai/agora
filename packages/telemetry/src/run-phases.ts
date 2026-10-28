import { trace } from "@opentelemetry/api";
import { ATTR_AGORA_RUN_ID } from "./names.ts";

/** ADR-0072: closed names and a run id only; safe inside Temporal's deterministic sandbox too. */
export function recordRunPhase(
  name:
    | "run.commit_to_signal"
    | "run.schedule_to_child"
    | "run.task_to_working"
    | "run.task_to_model"
    | "run.last_token_to_post",
  runId: string,
  from: number,
  until: number,
): void {
  const span = trace.getTracer("@agora/telemetry").startSpan(name, {
    startTime: from,
    attributes: { [ATTR_AGORA_RUN_ID]: runId },
  });
  span.end(until);
}
