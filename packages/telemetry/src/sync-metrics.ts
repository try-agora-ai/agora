import { metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_CONNECTORS_DELAY_REASON,
  ATTR_AGORA_CONNECTORS_PROVIDER,
  METRIC_CONNECTORS_SYNC_DELAYED,
} from "./names.ts";

// #317: the syncs of the Connectors delayed by a failure that may resolve itself. The provider that exports them is
// registered by `startTelemetry`.

let delayed: ReturnType<typeof createCounter> | undefined;

function createCounter() {
  return metrics.getMeter("@agora/telemetry").createCounter(METRIC_CONNECTORS_SYNC_DELAYED, {
    unit: "{sync}",
    description: "Syncs of the Connectors that became delayed, by provider and reason",
  });
}

/** Counts a sync that became delayed, by its provider and the code of why, without any id (ADR-0014). */
export function recordSyncDelayed(provider: string, reason: string): void {
  delayed ??= createCounter();
  delayed.add(1, { [ATTR_AGORA_CONNECTORS_PROVIDER]: provider, [ATTR_AGORA_CONNECTORS_DELAY_REASON]: reason });
}
