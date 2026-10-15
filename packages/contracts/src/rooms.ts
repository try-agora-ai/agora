import { z } from "zod";
import { RoomId, UserId } from "./ids.ts";

export const CreateRoomBody = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, { error: "Enter a name for the Room." })
    .max(80, { error: "Use at most 80 characters for the Room name." }),
});
export type CreateRoomBody = z.infer<typeof CreateRoomBody>;

export const RoomParam = z.strictObject({ roomId: RoomId });

const RoomSummary = z.strictObject({
  id: RoomId,
  name: z.string(),
  createdAt: z.iso.datetime(),
});

/** Response of `POST /rooms`. */
export const RoomCreatedResponse = RoomSummary;
export type RoomCreatedResponse = z.infer<typeof RoomCreatedResponse>;

/** Response of `GET /rooms`: the Rooms the person is an active member of, the most recent activity first. */
export const RoomListResponse = z.strictObject({ rooms: z.array(RoomSummary) });
export type RoomListResponse = z.infer<typeof RoomListResponse>;

const RoomRole = z.enum(["admin", "member"]);

/** Response of `GET /rooms/:roomId`, only for an active member of the Room. */
export const RoomResponse = RoomSummary.extend({
  members: z.array(z.strictObject({ userId: UserId, name: z.string(), role: RoomRole })),
});
export type RoomResponse = z.infer<typeof RoomResponse>;
