import { z } from "zod";
import { AgentId, CallId, UserId } from "./ids.ts";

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
 * Body of `POST /internal/call-bridge/calls/:callId/utterances`: one turn a person spoke, transcribed. Who spoke is the
 * identity of the track it came from, which the API's own join token gave; `key` names the turn, so a turn sent again
 * is written once.
 */
export const BridgeUtteranceBody = z.strictObject({
  speaker: UserId,
  key: z.string().min(1).max(200),
  text: z.string().min(1).max(10_000),
  durationMs: z.number().int().min(0),
});
export type BridgeUtteranceBody = z.infer<typeof BridgeUtteranceBody>;

/** Response of the same route: the turn's line in the Room's log, or null when it was not written (no member spoke). */
export const BridgeUtteranceResponse = z.strictObject({ seq: z.number().int().positive().nullable() });
export type BridgeUtteranceResponse = z.infer<typeof BridgeUtteranceResponse>;
