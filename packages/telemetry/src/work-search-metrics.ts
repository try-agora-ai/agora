import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_WORK_SEARCH_RESULT, METRIC_WORK_SEARCH_COUNT } from "./names.ts";

let searches: Counter | undefined;

/**
 * Counts a search of Work (#651) by whether it found something: `found` or `empty`. Nothing else: never the query,
 * which is what the person typed and often part of a message, nor the person or the workspace (ADR-0014).
 */
export function recordWorkSearch(found: boolean): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  searches ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_WORK_SEARCH_COUNT, {
    unit: "{search}",
    description: "Searches of Work, by whether they found something",
  });
  searches.add(1, { [ATTR_AGORA_WORK_SEARCH_RESULT]: found ? "found" : "empty" });
}
