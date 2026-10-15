import { z } from "zod";
import { RoomId } from "./ids.ts";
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

/** Query of `GET /realtime`: one `room` per Room the tab follows, each Room once. */
export const RealtimeQuery = z.strictObject({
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

/**
 * `event: ready`, the first event of every connection: the Room's `seq` now, where the stream starts when no
 * position was given (the history comes from `GET /rooms/:roomId/events`).
 */
export const RealtimeReady = z.strictObject({
  rooms: z.array(z.strictObject({ roomId: RoomId, lastSeq: z.number().int().min(0) })),
});
export type RealtimeReady = z.infer<typeof RealtimeReady>;

/** `event: room.event`, with `id:` set to the seq: an event of the log of the Room. */
export const RealtimeRoomEvent = z.strictObject({ roomId: RoomId, event: RoomEvent });
export type RealtimeRoomEvent = z.infer<typeof RealtimeRoomEvent>;

/** `event: room.ended`: the person stopped being an active member, and the stream sends nothing more of the Room. */
export const RealtimeRoomEnded = z.strictObject({ roomId: RoomId, reason: z.enum(["not_a_member"]) });
export type RealtimeRoomEnded = z.infer<typeof RealtimeRoomEnded>;
