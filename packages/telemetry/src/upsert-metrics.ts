import { metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_UPSERT_STATUS,
  METRIC_UPSERT_ATTEMPTS,
  METRIC_UPSERT_COUNT,
  METRIC_UPSERT_QUEUE_DURATION,
} from "./names.ts";

// #244: the metrics of the Connectors' upsert queue. The provider that exports them is registered by `startTelemetry`.

/** An upsert at its end, as the metrics count it: how it ended, its attempts and its time in the queue. */
type FinishedUpsert = { status: string; attempts: number; queueMs: number };

let upsertInstruments: ReturnType<typeof createUpsertInstruments> | undefined;

function createUpsertInstruments() {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  const meter = metrics.getMeter("@agora/telemetry");
  return {
    count: meter.createCounter(METRIC_UPSERT_COUNT, {
      unit: "{upsert}",
      description: "Upserts that reached their end, by status",
    }),
    attempts: meter.createHistogram(METRIC_UPSERT_ATTEMPTS, {
      unit: "{attempt}",
      description: "Attempts of the call to the Core each upsert took",
    }),
    queueDuration: meter.createHistogram(METRIC_UPSERT_QUEUE_DURATION, {
      unit: "s",
      description: "From when a document was put on the queue to its end",
    }),
  };
}

/** Counts an upsert that reached its end. In memory until the reader exports it: a collector that is down never delays the queue. */
export function recordUpsertEnd(upsert: FinishedUpsert): void {
  upsertInstruments ??= createUpsertInstruments();
  const by = { [ATTR_AGORA_UPSERT_STATUS]: upsert.status };
  upsertInstruments.count.add(1, by);
  upsertInstruments.attempts.record(upsert.attempts, by);
  upsertInstruments.queueDuration.record(upsert.queueMs / 1000, by);
}
