import { type Counter, type Histogram, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_OUTPUT_CHECK_VERDICT, METRIC_OUTPUT_CHECK_COUNT, METRIC_OUTPUT_CHECK_DURATION } from "./names.ts";

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

let count: Counter | undefined;
let duration: Histogram | undefined;

/** #302: a verdict of the Output Checker recorded in the log of audit, by verdict, and how long it took. */
export function recordOutputCheck(check: { verdict: "passed" | "flagged" | "failed"; latencyMs: number }): void {
  count ??= meter().createCounter(METRIC_OUTPUT_CHECK_COUNT, {
    unit: "{check}",
    description: "Verdicts of the Output Checker on the replies posted with sources, by verdict",
  });
  duration ??= meter().createHistogram(METRIC_OUTPUT_CHECK_DURATION, {
    unit: "s",
    description: "How long the Output Checker took to answer, or to fail",
  });
  const attributes = { [ATTR_AGORA_OUTPUT_CHECK_VERDICT]: check.verdict };
  count.add(1, attributes);
  duration.record(check.latencyMs / 1000, attributes);
}
