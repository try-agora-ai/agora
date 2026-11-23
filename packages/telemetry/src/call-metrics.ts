import { type Counter, type Histogram, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_CALL_REPLY_HOP,
  ATTR_AGORA_CALL_VOICE_DELEGATION_OUTCOME,
  METRIC_CALL_REPLY_HOP_DURATION,
  METRIC_CALL_VOICE_DELEGATION_COUNT,
} from "./names.ts";

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

let hops: Histogram | undefined;
let delegations: Counter | undefined;

/**
 * The hops of a spoken reply in a call (#1217), in order: the question's end to its line in the Room, the line to the
 * run queued, queued to started, started to the reply posted, posted to handed to the voice bridge, handed to received
 * by it, received to its first sound; and `total`, the question's end to the first sound. p50 and p95 come from here.
 * #1218: with the speech-to-speech voice, `speech_to_acknowledgement` is the question's end to the first sound of the
 * agent's short confirmation, said before the Run replies.
 */
export type CallReplyHop =
  | "speech_to_line"
  | "line_to_queued"
  | "queued_to_started"
  | "started_to_posted"
  | "posted_to_handed"
  | "handed_to_received"
  | "received_to_first_audio"
  | "total"
  | "speech_to_acknowledgement";

/** #1217: how long one hop of a spoken reply in a call took; a hop not known is not recorded. */
export function recordCallReplyHop(hop: CallReplyHop, ms: number): void {
  hops ??= meter().createHistogram(METRIC_CALL_REPLY_HOP_DURATION, {
    unit: "s",
    description: "How long each hop of an agent's spoken reply in a call took, up to its first sound",
    // #1219: in seconds, around a reply's 0.5 to 10 s, for its p50 and p95; the SDK's default boundaries are for ms.
    advice: { explicitBucketBoundaries: [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15, 20, 30] },
  });
  hops.record(Math.max(0, ms) / 1000, { [ATTR_AGORA_CALL_REPLY_HOP]: hop });
}

/**
 * #1218 (ADR-0139): what became of a delegation of an agent's speech-to-speech voice: `accepted` when our gate gave
 * the agent the floor, `refused` when it did not, `answered` when the Run's reply was said through it, `expired` when
 * no reply came for it.
 */
export type CallVoiceDelegationOutcome = "accepted" | "refused" | "answered" | "expired";

export function recordCallVoiceDelegation(outcome: CallVoiceDelegationOutcome): void {
  delegations ??= meter().createCounter(METRIC_CALL_VOICE_DELEGATION_COUNT, {
    description: "Delegations of the agents' speech-to-speech voice in calls, by what the bridge did with them",
  });
  delegations.add(1, { [ATTR_AGORA_CALL_VOICE_DELEGATION_OUTCOME]: outcome });
}
