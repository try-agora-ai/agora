import { metrics } from "@opentelemetry/api";
import { ATTR_AGORA_DRIVE_API, ATTR_AGORA_DRIVE_RESULT, METRIC_DRIVE_CALLS, METRIC_DRIVE_CYCLE_LAG } from "./names.ts";

// #253: the calls the Connectors make to Google Drive and to the Sheets API. The provider that exports them is
// registered by `startTelemetry`.

let calls: ReturnType<typeof createCounter> | undefined;

function createCounter() {
  return metrics.getMeter("@agora/telemetry").createCounter(METRIC_DRIVE_CALLS, {
    unit: "{call}",
    description: "Calls to Google Drive's and Sheets' APIs, by API and result",
  });
}

/** Counts one call to Google by its API (`drive`, `sheets`) and its result, a code of our own (`ok`, …). */
export function recordDriveCall(api: string, result: string): void {
  calls ??= createCounter();
  calls.add(1, { [ATTR_AGORA_DRIVE_API]: api, [ATTR_AGORA_DRIVE_RESULT]: result });
}

let cycleLag: ReturnType<typeof createLagHistogram> | undefined;

function createLagHistogram() {
  return metrics.getMeter("@agora/telemetry").createHistogram(METRIC_DRIVE_CYCLE_LAG, {
    unit: "s",
    description: "Time since the last cycle of a Google Drive connector read its changes, at the start of the next",
  });
}

/**
 * #254: how far behind Drive a cycle of a synced connector starts, the most a change waits to be read. No attribute:
 * the number of connectors grows with the customers, and an id would make one series each.
 */
export function recordDriveCycleLag(lagMs: number): void {
  cycleLag ??= createLagHistogram();
  cycleLag.record(lagMs / 1000);
}
