import { type Histogram, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_CALL_REPLY_HOP, METRIC_CALL_REPLY_HOP_DURATION } from "./names.ts";

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

let hops: Histogram | undefined;

/**
 * The hops of a spoken reply in a call (#1217), in order: the question's end to its line in the Room, the line to the
 * run queued, queued to started, started to the reply posted, posted to handed to the voice bridge, handed to received
 * by it, received to its first sound; and `total`, the question's end to the first sound. p50 and p95 come from here.
 */
export type CallReplyHop =
  | "speech_to_line"
  | "line_to_queued"
  | "queued_to_started"
  | "started_to_posted"
  | "posted_to_handed"
  | "handed_to_received"
  | "received_to_first_audio"
  | "total";

/** #1217: how long one hop of a spoken reply in a call took; a hop not known is not recorded. */
export function recordCallReplyHop(hop: CallReplyHop, ms: number): void {
  hops ??= meter().createHistogram(METRIC_CALL_REPLY_HOP_DURATION, {
    unit: "s",
    description: "How long each hop of an agent's spoken reply in a call took, up to its first sound",
  });
  hops.record(Math.max(0, ms) / 1000, { [ATTR_AGORA_CALL_REPLY_HOP]: hop });
}
