import { metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_UPSERT_FAILURE_CODE,
  ATTR_AGORA_UPSERT_LAUNCH_RESULT,
  ATTR_AGORA_UPSERT_STATUS,
  METRIC_UPSERT_ATTEMPTS,
  METRIC_UPSERT_COUNT,
  METRIC_UPSERT_LAUNCH_RECOVERIES,
  METRIC_UPSERT_LAUNCH_UNCONFIRMED,
  METRIC_UPSERT_LAUNCH_UNCONFIRMED_AGE,
  METRIC_UPSERT_QUEUE_DURATION,
} from "./names.ts";

// #244: the metrics of the Connectors' upsert queue. The provider that exports them is registered by `startTelemetry`.

/**
 * An upsert at its end, as the metrics count it: how it ended, the code of its reason when it failed, its attempts and
 * its time in the queue.
 */
type FinishedUpsert = { status: string; failureCode?: string; attempts: number; queueMs: number };

let upsertInstruments: ReturnType<typeof createUpsertInstruments> | undefined;

function createUpsertInstruments() {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  const meter = metrics.getMeter("@agora/telemetry");
  return {
    count: meter.createCounter(METRIC_UPSERT_COUNT, {
      unit: "{upsert}",
      description: "Upserts that reached their end, by status, and by reason when they failed",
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
  // #325: a failure is counted by its reason too, a code of our own; the histograms keep only the status.
  upsertInstruments.count.add(
    1,
    upsert.failureCode === undefined ? by : { ...by, [ATTR_AGORA_UPSERT_FAILURE_CODE]: upsert.failureCode },
  );
  upsertInstruments.attempts.record(upsert.attempts, by);
  upsertInstruments.queueDuration.record(upsert.queueMs / 1000, by);
}

/** #325: one round of the recovery of upsert launches, as the Connectors run it. Counts only: never an id. */
type LaunchRecovery = { launched: number; uncertain: number; unconfirmed: number; oldestUnconfirmedMs: number };

let recoveryInstruments: ReturnType<typeof createRecoveryInstruments> | undefined;

function createRecoveryInstruments() {
  const meter = metrics.getMeter("@agora/telemetry");
  return {
    recoveries: meter.createCounter(METRIC_UPSERT_LAUNCH_RECOVERIES, {
      unit: "{launch}",
      description: "Upserts the recovery launched again, by result: launched, or uncertain still",
    }),
    unconfirmed: meter.createGauge(METRIC_UPSERT_LAUNCH_UNCONFIRMED, {
      unit: "{upsert}",
      description: "Queued upserts whose launch Temporal has not confirmed, after the last round of the recovery",
    }),
    unconfirmedAge: meter.createGauge(METRIC_UPSERT_LAUNCH_UNCONFIRMED_AGE, {
      unit: "s",
      description: "Time since the oldest upsert whose launch is unconfirmed was put on the queue",
    }),
  };
}

/**
 * #325: counts what a round of the recovery launched and what stayed uncertain, and measures the upserts whose launch is
 * still unconfirmed, by number and by the age of the oldest. No attribute but the result: the gauges are of the whole
 * queue, across workspaces (ADR-0014).
 */
export function recordUpsertLaunchRecovery(recovery: LaunchRecovery): void {
  recoveryInstruments ??= createRecoveryInstruments();
  recoveryInstruments.recoveries.add(recovery.launched, { [ATTR_AGORA_UPSERT_LAUNCH_RESULT]: "launched" });
  recoveryInstruments.recoveries.add(recovery.uncertain, { [ATTR_AGORA_UPSERT_LAUNCH_RESULT]: "uncertain" });
  recoveryInstruments.unconfirmed.record(recovery.unconfirmed);
  recoveryInstruments.unconfirmedAge.record(recovery.oldestUnconfirmedMs / 1000);
}
