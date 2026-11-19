import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_DIRECT_MESSAGE_RESULT, METRIC_DIRECT_MESSAGE_OPENED } from "./names.ts";

// ADR-0135: how often people open a direct message, and how often it is a new one, counted without people.

let opened: Counter | undefined;

/** A direct message opened, counted by whether it was created or found: no workspace, person nor Room (ADR-0014). */
export function recordDirectMessageOpened(result: "created" | "found"): void {
  opened ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_DIRECT_MESSAGE_OPENED, {
    unit: "{direct_message}",
    description: "Direct messages opened, by whether each was created or found",
  });
  opened.add(1, { [ATTR_AGORA_DIRECT_MESSAGE_RESULT]: result });
}
