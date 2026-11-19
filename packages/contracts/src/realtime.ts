import { z } from "zod";
import { AgentId, RoomId, UserId } from "./ids.ts";
import { RoomEvent } from "./rooms.ts";

const MAX_ROOMS_PER_CONNECTION = 20;

// A Room id as `RoomId` accepts it, then the optional position.
const SUBSCRIPTION = /^(room_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::(\d{1,15}))?$/;

/**
 * `subscribe(room_id, last_seen_seq?)` as it travels: `room_…` or `room_…:<last_seen_seq>`. SSE only carries data
 * from the server, so the subscriptions go in the request that opens the stream (#13).
 */
const RoomSubscription = z
  .string()
  .regex(SUBSCRIPTION, { error: "Expected room_… or room_…:<last seen seq>" })
  .transform((value) => {
    const [, roomId = "", seq] = SUBSCRIPTION.exec(value) ?? [];
    return seq === undefined ? { roomId } : { roomId, lastSeenSeq: Number(seq) };
  });

/**
 * Query of `GET /realtime`: one `room` per Room the tab follows, each Room once. `stream` is an id the browser draws
 * for this connection: with it, the connection counts as the person's presence in the Rooms while its heartbeat goes
 * on (#15); without it, the connection only watches.
 */
export const RealtimeQuery = z.strictObject({
  stream: z.uuid().optional(),
  room: z
    .union([RoomSubscription.transform((one) => [one]), z.array(RoomSubscription)])
    .refine((rooms) => rooms.length <= MAX_ROOMS_PER_CONNECTION, {
      error: `Follow at most ${MAX_ROOMS_PER_CONNECTION} Rooms in one connection.`,
    })
    .refine((rooms) => new Set(rooms.map((room) => room.roomId)).size === rooms.length, {
      error: "Follow each Room once.",
    }),
});

/** Headers of `GET /realtime`. The browser sends `Last-Event-ID` when it reconnects on its own: the last seq seen. */
export const RealtimeHeaders = z.object({ "last-event-id": z.coerce.number().int().min(0).optional() });

/** `event: room.event`, with `id:` set to the seq: an event of the log of the Room. */
export const RealtimeRoomEvent = z.strictObject({ roomId: RoomId, event: RoomEvent });
export type RealtimeRoomEvent = z.infer<typeof RealtimeRoomEvent>;

/**
 * `event: room.ended`: the person stopped being an active member, and the stream sends nothing more of the Room:
 * `suspended` when they lost access to a Collection it requires (#304), `not_a_member` otherwise.
 */
export const RealtimeRoomEnded = z.strictObject({ roomId: RoomId, reason: z.enum(["not_a_member", "suspended"]) });
export type RealtimeRoomEnded = z.infer<typeof RealtimeRoomEnded>;

/**
 * `event: room.presence`, without `id` (ephemeral, #15): the people present in the Room now, the whole list, sent
 * when it changes. Only people: an agent is never present. The client starts from nobody.
 */
export const RealtimePresence = z.strictObject({ roomId: RoomId, present: z.array(UserId) });
export type RealtimePresence = z.infer<typeof RealtimePresence>;

/**
 * #320: what the agent's run is doing, and for how long it has been, by the server's clock when the event was sent;
 * the client counts on from there. Only the kind of step, never what the tool was asked. #385: a run waiting for
 * another run names that run's agent, so the Room shows "Waiting for @Analista". #522: waiting for the model's first
 * token, writing, having the reply checked, writing it again; never a piece of the reply nor its length (ADR-0035).
 */
const AgentStep = z.union([
  z.strictObject({ kind: z.literal("searching_library"), elapsedMs: z.number().int().nonnegative() }),
  z.strictObject({
    kind: z.union([
      z.literal("waiting_for_model"),
      z.literal("writing"),
      z.literal("checking_reply"),
      z.literal("writing_again"),
    ]),
    elapsedMs: z.number().int().nonnegative(),
  }),
  z.strictObject({ kind: z.literal("waiting_for_run"), agentId: AgentId, elapsedMs: z.number().int().nonnegative() }),
]);

/** Who is writing. Only people send it for now; an agent writing comes from its run, with the same line on screen. */
const TypingAuthor = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("user"), id: UserId }),
  z.strictObject({ type: z.literal("agent"), id: AgentId, step: AgentStep.optional() }),
]);

/**
 * `event: room.typing`, without `id` (ephemeral, #15): who is writing in the Room now, never the person who receives
 * it, the whole list, sent when it changes. The client starts from nobody.
 */
export const RealtimeTyping = z.strictObject({ roomId: RoomId, typing: z.array(TypingAuthor) });
export type RealtimeTyping = z.infer<typeof RealtimeTyping>;

/**
 * `event: ready`, the first event: each Room's current seq and complete ephemeral state, including empty lists.
 * Without a cursor, history comes from HTTP; `live` is optional for older servers (ADR-0005).
 */
export const RealtimeReady = z.strictObject({
  rooms: z.array(z.strictObject({ roomId: RoomId, lastSeq: z.number().int().min(0) })),
  live: z
    .array(
      z.strictObject({
        roomId: RoomId,
        present: RealtimePresence.shape.present,
        typing: RealtimeTyping.shape.typing,
      }),
    )
    .optional(),
});
export type RealtimeReady = z.infer<typeof RealtimeReady>;

/** `POST /realtime/heartbeat`: the connection `streamId` is alive and keeps the person present in these Rooms. */
export const RealtimeHeartbeatBody = z.strictObject({
  streamId: z.uuid(),
  rooms: z.array(RoomId).min(1).max(MAX_ROOMS_PER_CONNECTION),
});

/**
 * `POST /realtime/typing`: `typing(room_id)`. `true` while the person writes, repeated at most every 2 seconds;
 * `false` when they send or empty the composer. Only that the person writes travels, never what.
 */
export const RealtimeTypingBody = z.strictObject({ roomId: RoomId, typing: z.boolean() });

/**
 * `event: room.mentioned`, without `id`: a message in one of the person's Rooms mentions them (#17), whichever Rooms
 * the stream follows. The list of Rooms shows "@" beside it until the person opens it.
 */
export const RealtimeMentioned = z.strictObject({ roomId: RoomId });
export type RealtimeMentioned = z.infer<typeof RealtimeMentioned>;

/**
 * `event: room.attention`, without `id`: something in one of the person's Rooms asks for their attention, whichever
 * Rooms the stream follows (#388, #417). `approvals` or `working` changed, and the list of Rooms reads the current
 * counts and working state again; `direct_message`: the other person wrote in the person's direct message `roomId`
 * (#1161), and the list of direct messages and "Waiting on you" are read again. No content and no `seq`; a suspended
 * member never gets it.
 */
export const RealtimeAttention = z.strictObject({
  roomId: RoomId,
  kind: z.enum(["approvals", "working", "direct_message"]),
});
export type RealtimeAttention = z.infer<typeof RealtimeAttention>;

/** `event: reconnect`, without `id`: rotate before the stream lifetime ends, keeping the old stream until ready. */
export const RealtimeReconnect = z.strictObject({ reason: z.literal("lifetime") });
export type RealtimeReconnect = z.infer<typeof RealtimeReconnect>;
