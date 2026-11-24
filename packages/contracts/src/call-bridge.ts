import { z } from "zod";
import { AgentId, CallId, RunId, UserId } from "./ids.ts";

// #1216 (ADR-0140): what the call's voice bridge and the API say to each other, over the API's internal routes
// (`/internal/call-bridge`), with the bridge's own token. The bridge has no database and no key of the media server:
// the API tells it which calls to be in and gives it a token for each agent of them.

/** Response of `GET /internal/call-bridge/calls`: the calls inside a Room that are going on now, in any workspace. */
export const BridgeCallsResponse = z.strictObject({
  calls: z.array(z.strictObject({ callId: CallId })),
});
export type BridgeCallsResponse = z.infer<typeof BridgeCallsResponse>;

export const BridgeCallParam = z.strictObject({ callId: CallId });

/**
 * Response of `POST /internal/call-bridge/calls/:callId/join`: where the media server is, the room of the call, and a
 * short token for each agent of the call, which admits it as its own `agent_…`, shown by its name.
 */
export const BridgeJoinResponse = z.strictObject({
  callId: CallId,
  url: z.url(),
  room: z.string().min(1),
  agents: z.array(z.strictObject({ agentId: AgentId, name: z.string(), token: z.string().min(1) })),
});
export type BridgeJoinResponse = z.infer<typeof BridgeJoinResponse>;

/**
 * #1255: who spoke a turn of an external meeting: the name the meeting showed for them while they spoke, by the
 * timeline of who speaks there (ADR-0144), or null when the bridge could not tell (written as "Participant").
 */
const BridgeExternalSpeaker = z.strictObject({ name: z.string().trim().min(1).max(200).nullable() });

/**
 * Body of `POST /internal/call-bridge/calls/:callId/utterances`: one turn a person spoke, transcribed. Who spoke is the
 * identity of the track it came from, which the API's own join token gave; `key` names the turn, so a turn sent again
 * is written once. #1255: a turn of an external meeting's track has an external speaker instead, by name.
 */
export const BridgeUtteranceBody = z.strictObject({
  speaker: z.union([UserId, BridgeExternalSpeaker]),
  key: z.string().min(1).max(200),
  text: z.string().min(1).max(10_000),
  durationMs: z.number().int().min(0),
});
export type BridgeUtteranceBody = z.infer<typeof BridgeUtteranceBody>;

/** Response of the same route: the turn's line in the Room's log, or null when it was not written (no member spoke). */
export const BridgeUtteranceResponse = z.strictObject({ seq: z.number().int().positive().nullable() });
export type BridgeUtteranceResponse = z.infer<typeof BridgeUtteranceResponse>;

/**
 * #1217: response of `GET /internal/call-bridge/calls/:callId/speech`, which waits a while for the next reply of the
 * call to say: which agent says it, the text as it is spoken, and when each step before it happened, for the latency
 * by hop (`triggerSeq` is the person's line the reply answers). 204 when nothing came while it waited.
 */
export const BridgeSpeechResponse = z.strictObject({
  runId: RunId,
  agentId: AgentId,
  text: z.string().min(1),
  triggerSeq: z.number().int().positive(),
  times: z.strictObject({
    lineAt: z.iso.datetime().nullable(),
    runQueuedAt: z.iso.datetime(),
    runStartedAt: z.iso.datetime().nullable(),
    replyPostedAt: z.iso.datetime(),
    handedAt: z.iso.datetime(),
  }),
});
export type BridgeSpeechResponse = z.infer<typeof BridgeSpeechResponse>;

export const BridgeSpeechParam = z.strictObject({ callId: CallId, runId: RunId });

/**
 * #1217: body of `POST /internal/call-bridge/calls/:callId/speech/:runId/ended`: the reply was said to the end, cut by
 * a person who began to speak, or not said (the voice failed, the agent was not in the room). 204.
 */
export const BridgeSpeechEndedBody = z.strictObject({
  outcome: z.enum(["spoken", "interrupted", "failed"]),
});
export type BridgeSpeechEndedBody = z.infer<typeof BridgeSpeechEndedBody>;

/** #1339 (ADR-0153): the start of a minute, UTC: a minute is the unit a call's use is reported and billed in. */
export const UsageMinute = z.iso
  .datetime()
  .refine((at) => Date.parse(at) % 60_000 === 0, { error: "the start of a minute" });

/**
 * #1339 (ADR-0153): body of `POST /internal/call-bridge/calls/:callId/usage`: what the bridge measured in each minute of
 * the call, by use and participant: a person's speech transcribed (`user_…`, or `call_…` for an external meeting's one
 * track), an agent's reply said by the pipeline, or its speech-to-speech session open (`agent_…`). Ids and milliseconds
 * only. A minute sent again changes nothing; none at all is the bridge asking whether the agents must leave.
 */
export const BridgeUsageBody = z.strictObject({
  windows: z
    .array(
      z.strictObject({
        source: z.enum(["call_transcription", "call_voice", "call_session"]),
        participant: z.union([UserId, AgentId, CallId]),
        windowStart: UsageMinute,
        ms: z.number().int().min(0).max(60_000),
      }),
    )
    .min(0)
    .max(500),
});
export type BridgeUsageBody = z.infer<typeof BridgeUsageBody>;

/** #1339: response of a usage report: `leave`, the call's agents must be out now (out of credits, or the call ended). */
export const CallUsageResponse = z.strictObject({ leave: z.boolean() });
export type CallUsageResponse = z.infer<typeof CallUsageResponse>;
