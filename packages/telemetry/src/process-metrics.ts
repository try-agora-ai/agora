import type { MeterProvider } from "@opentelemetry/api";
import { METRIC_PROCESS_UP } from "./names.ts";

/**
 * #1078: reports the process as up, with the value 1 and no attribute, every time the reader collects (every minute).
 * The service and environment come from the resource; when the series stops, the process stopped or stopped exporting.
 */
export function observeProcessUp(provider: MeterProvider): void {
  provider
    .getMeter("@agora/telemetry")
    .createObservableGauge(METRIC_PROCESS_UP, { unit: "1", description: "1 while the process is running" })
    .addCallback((result) => result.observe(1));
}
