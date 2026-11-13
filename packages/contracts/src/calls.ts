import { z } from "zod";
import { AgentId, CallId, EventId, RoomId } from "./ids.ts";

// #1043: a Google Meet call of a Room, with agents that listen and speak in it through a meeting bot each.

/** Only a Google Meet link: `https://meet.google.com/abc-defg-hij`, with or without a query. */
export const MeetingUrl = z
  .url()
  .regex(/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}(\?.*)?$/, { error: "Expected a Google Meet link" });

/** Body of `POST /rooms/:roomId/calls`: the meeting and the agents of the Room to bring, one bot each. */
export const StartCallBody = z.strictObject({
  /** The `call.started` event's id, kept for every retry of the same start. */
  eventId: EventId,
  meetingUrl: MeetingUrl,
  agentIds: z.array(AgentId).min(1).max(3),
});
export type StartCallBody = z.infer<typeof StartCallBody>;

export const CallParam = z.strictObject({ roomId: RoomId, callId: CallId });

/** How each agent is in the call, as the meeting bot reports it and the participation gate leaves it. */
export const CallAgentState = z.enum(["joining", "waiting_room", "in_call", "left", "failed"]);
export type CallAgentState = z.infer<typeof CallAgentState>;

/** Response of `POST /rooms/:roomId/calls` and `GET /rooms/:roomId/calls/active` (null when there is none). */
export const CallResponse = z.strictObject({
  callId: CallId,
  roomId: RoomId,
  state: z.enum(["active", "ended"]),
  startedAt: z.iso.datetime(),
  agents: z.array(
    z.strictObject({
      agentId: AgentId,
      name: z.string(),
      state: CallAgentState,
      /** Asked to be quiet in the call: silent on its own until then, unless called by name. */
      silencedUntil: z.iso.datetime().nullable(),
      /** The participation gate found something to add and is waiting to be let in. */
      handRaised: z.boolean(),
    }),
  ),
});
export type CallResponse = z.infer<typeof CallResponse>;

export const ActiveCallResponse = z.strictObject({ call: CallResponse.nullable() });
export type ActiveCallResponse = z.infer<typeof ActiveCallResponse>;
