import { metrics } from "@opentelemetry/api";
import { ATTR_AGORA_DRIVE_API, ATTR_AGORA_DRIVE_RESULT, METRIC_DRIVE_CALLS } from "./names.ts";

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
