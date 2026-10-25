import { type Histogram, metrics } from "@opentelemetry/api";
import { METRIC_SCHEDULE_ACTIVE, METRIC_SCHEDULE_WAIT } from "./names.ts";

let instruments: { wait: Histogram; active: Histogram } | undefined;

/**
 * #383: a run of a Room's schedule started working: how long it waited queued since it was asked for, and how many
 * runs work in its Room with it, itself included. No attribute: not the workspace, the Room, the agent nor the run.
 */
export function recordRunStarted(start: { waitedMs: number; activeInRoom: number }): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  const meter = metrics.getMeter("@agora/telemetry");
  instruments ??= {
    wait: meter.createHistogram(METRIC_SCHEDULE_WAIT, {
      unit: "s",
      description: "How long each run waited queued in its Room's schedule before it worked",
    }),
    active: meter.createHistogram(METRIC_SCHEDULE_ACTIVE, {
      unit: "{run}",
      description: "Runs working in a Room when one of its runs starts, that one included",
    }),
  };
  instruments.wait.record(start.waitedMs / 1000);
  instruments.active.record(start.activeInRoom);
}
