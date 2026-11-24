import { z } from "zod";
import { AgentId, CallId, EventId, RoomId, UserId } from "./ids.ts";

// #1043: a call of a Room, with agents that listen and speak in it. #1214 (ADR-0138): inside the Room itself;
// #1230 (ADR-0143): or in an external meeting of Google Meet, Zoom or Teams, through the meeting gateway.

/** Where a call happens: inside the Room (`livekit`), or in an external meeting of one of these platforms. */
export const CallPlatform = z.enum(["livekit", "google_meet", "zoom", "teams"]);
export type CallPlatform = z.infer<typeof CallPlatform>;
export type MeetingPlatform = Exclude<CallPlatform, "livekit">;

/** The platform of an external meeting's link, or null when it is not a meeting link of one we take. */
export function meetingPlatformOf(url: string): MeetingPlatform | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname, pathname } = new URL(url);
  if (protocol !== "https:") return null;
  if (hostname === "meet.google.com" && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(pathname)) return "google_meet";
  // A company's own subdomain (`acme.zoom.us`, `us06web.zoom.us`) serves the same meetings.
  if ((hostname === "zoom.us" || hostname.endsWith(".zoom.us")) && /^\/[jw]\/\d+$/.test(pathname)) return "zoom";
  if (hostname === "teams.microsoft.com" && /^\/(l\/meetup-join\/.+|meet\/\d+)$/.test(pathname)) return "teams";
  if (hostname === "teams.live.com" && /^\/meet\/\d+$/.test(pathname)) return "teams";
  return null;
}

/** Only a link to a meeting of Google Meet, Zoom or Teams, as `meetingPlatformOf` recognizes it. */
const MeetingUrl = z
  .url()
  .refine((url) => meetingPlatformOf(url) !== null, { error: "Expected a Google Meet, Zoom or Teams meeting link" });

/**
 * Body of `POST /rooms/:roomId/calls`: the agents of the Room to bring. #1214 (ADR-0138): without a meeting link, the
 * call is inside the Room itself; with one, the meeting gateway takes the agents to that external meeting (#1230).
 */
export const StartCallBody = z.strictObject({
  /** The `call.started` event's id, kept for every retry of the same start. */
  eventId: EventId,
  meetingUrl: MeetingUrl.optional(),
  agentIds: z.array(AgentId).min(1).max(3),
});
export type StartCallBody = z.infer<typeof StartCallBody>;

export const CallParam = z.strictObject({ roomId: RoomId, callId: CallId });

/**
 * #1214 (ADR-0138): response of `POST /rooms/:roomId/call/join`: where to connect and a short token that lets the
 * person into the room of the Room's call, as their own `user_…`. The token only admits; it is not kept.
 */
export const CallJoinResponse = z.strictObject({
  callId: CallId,
  /** The media server, as its client SDK takes it (`wss://…`). */
  url: z.url(),
  token: z.string().min(1),
  /** The room of the media server the token admits to, named after the call. */
  room: z.string().min(1),
  identity: UserId,
});
export type CallJoinResponse = z.infer<typeof CallJoinResponse>;

/** How each agent is in the call, as the meeting bot reports it and the participation gate leaves it. */
const CallAgentState = z.enum(["joining", "waiting_room", "in_call", "left", "failed"]);

/**
 * #1244 (ADR-0143): where the meeting gateway is in an external meeting: `joining` until the meeting answers, `lobby`
 * while it waits for the host to let it in, `in_call` once in, `denied` when the host or the platform refused it, `left`
 * when it went out, `failed` when it could not go on.
 */
export const MeetingState = z.enum(["joining", "lobby", "in_call", "denied", "left", "failed"]);
export type MeetingState = z.infer<typeof MeetingState>;

/** Response of `POST /rooms/:roomId/calls` and `GET /rooms/:roomId/calls/active` (null when there is none). */
export const CallResponse = z.strictObject({
  callId: CallId,
  roomId: RoomId,
  state: z.enum(["active", "ended"]),
  startedAt: z.iso.datetime(),
  // #1244: where the call happens; absent from an API from before #1244, whose calls the web started in the Room.
  platform: CallPlatform.default("livekit"),
  /**
   * #1244: where the meeting gateway is in the external meeting, as it answers now; null for a call inside the Room, or
   * while the gateway has not answered.
   */
  meetingState: MeetingState.nullable().default(null),
  /**
   * #1294: the people in a call inside the Room now, as its media server lists them, for whoever has not joined it yet.
   * Only in `GET /rooms/:roomId/calls/active?include=people` (`ActiveCallQuery`): a tab with an earlier bundle reads
   * this object strictly and asks for nothing, so it never gets the field (ADR-0144's two steps). Empty for an external
   * meeting and a reading that could not list them. Ids only: the Room names its own people.
   */
  people: z.array(z.strictObject({ userId: UserId })).optional(),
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

/** #1294: `include=people` asks the call in progress with the people in it (`CallResponse.people`). */
export const ActiveCallQuery = z.strictObject({ include: z.literal("people").optional() });

export const ActiveCallResponse = z.strictObject({ call: CallResponse.nullable() });
export type ActiveCallResponse = z.infer<typeof ActiveCallResponse>;

/**
 * #1043: a call as the Room's Meetings list shows it. `scheduled` is a call a calendar invite set for later, with no
 * bot in the meeting yet; `scheduledFor` is the event's start, only for a call an invite made.
 */
export const RoomCallListing = z.strictObject({
  callId: CallId,
  state: z.enum(["scheduled", "active", "ended"]),
  /** #1293: where the call happens, so Meetings tells a call of the Room from an external meeting. */
  platform: CallPlatform,
  title: z.string(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  scheduledFor: z.iso.datetime().nullable(),
  agents: z.array(z.strictObject({ agentId: AgentId, name: z.string() })),
  /** How many lines were spoken in the call. */
  lines: z.number().int().min(0),
  /** Whether an agent posted the call's summary, its reply to the `call.ended`. */
  hasSummary: z.boolean(),
});
export type RoomCallListing = z.infer<typeof RoomCallListing>;

/** Response of `GET /rooms/:roomId/calls`: the Room's calls, the newest first. */
export const RoomCallsResponse = z.strictObject({ calls: z.array(RoomCallListing) });
export type RoomCallsResponse = z.infer<typeof RoomCallsResponse>;

/**
 * Response of `GET /rooms/:roomId/calls/:callId`: the call's listing, every line spoken in it in order (its
 * `call.utterance` events) and its summary (the agent's reply to its `call.ended`), null while there is none.
 */
export const RoomCallResponse = RoomCallListing.extend({
  transcript: z.array(
    z.strictObject({
      seq: z.number().int().positive(),
      speaker: z.strictObject({ name: z.string(), userId: UserId.optional() }),
      text: z.string(),
      createdAt: z.iso.datetime(),
    }),
  ),
  summary: z.strictObject({ seq: z.number().int().positive(), agentId: AgentId, text: z.string() }).nullable(),
  /** The notes written from the transcript when the call ended; null before, or when they could not be written. */
  notes: z
    .strictObject({
      summary: z.string(),
      decisions: z.array(z.string()),
      tasks: z.array(z.strictObject({ title: z.string(), owner: z.string().nullable(), due: z.string().nullable() })),
      openQuestions: z.array(z.string()),
    })
    .nullable()
    .default(null),
});
export type RoomCallResponse = z.infer<typeof RoomCallResponse>;
