import { metrics } from "@opentelemetry/api";
import { ATTR_AGORA_NOTION_RESULT, METRIC_NOTION_CALLS, METRIC_NOTION_CYCLE_LAG } from "./names.ts";

// #251: the calls the Connectors make to Notion. The provider that exports them is registered by `startTelemetry`.

let calls: ReturnType<typeof createCounter> | undefined;

function createCounter() {
  return metrics.getMeter("@agora/telemetry").createCounter(METRIC_NOTION_CALLS, {
    unit: "{call}",
    description: "Calls to Notion's API, by result",
  });
}

/** Counts one call to Notion by its result, a code of our own (`ok`, `rate_limited`, `unauthorized`, …). */
export function recordNotionCall(result: string): void {
  calls ??= createCounter();
  calls.add(1, { [ATTR_AGORA_NOTION_RESULT]: result });
}

let cycleLag: ReturnType<typeof createLagHistogram> | undefined;

function createLagHistogram() {
  return metrics.getMeter("@agora/telemetry").createHistogram(METRIC_NOTION_CYCLE_LAG, {
    unit: "s",
    description: "How far behind Notion a connector's incremental cycle starts: the time since the cycle before looked",
  });
}

/** #252: how far behind Notion a cycle started, in milliseconds; recorded in seconds, without any id (ADR-0014). */
export function recordNotionCycleLag(lagMs: number): void {
  cycleLag ??= createLagHistogram();
  cycleLag.record(lagMs / 1000);
}
