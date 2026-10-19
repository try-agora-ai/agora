import { metrics } from "@opentelemetry/api";
import { ATTR_AGORA_NOTION_RESULT, METRIC_NOTION_CALLS } from "./names.ts";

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
