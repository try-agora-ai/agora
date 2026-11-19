import { z } from "zod";
import { RoomId, UserId } from "./ids.ts";

// ADR-0135: a direct message is kept as a Room of kind `direct` between two people of the workspace, so its id is a
// Room's: its messages, its log, reading and its live stream go through the Room's routes, for its two people only.

/** Body of `POST /direct-messages`: the person to talk with; the same pair always finds the same direct message. */
export const OpenDirectMessageBody = z.strictObject({ userId: UserId });
export type OpenDirectMessageBody = z.infer<typeof OpenDirectMessageBody>;

/** Param of `GET /direct-messages/:roomId`: a direct message is a Room, so its id is a Room's. */
export const DirectMessageParam = z.strictObject({ roomId: RoomId });

/**
 * A direct message as one of its two people sees it: `with` is the other one. `lastActivityAt` is its last message,
 * or its creation before any; `unread` counts the other's messages after where the person read up to.
 */
export const DirectMessageSummary = z.strictObject({
  id: RoomId,
  with: z.strictObject({ id: UserId, name: z.string() }),
  lastActivityAt: z.iso.datetime(),
  unread: z.number().int().min(0),
});
export type DirectMessageSummary = z.infer<typeof DirectMessageSummary>;

/** Response of `GET /direct-messages`: the person's direct messages, the most recent activity first. */
export const DirectMessageListResponse = z.strictObject({ directMessages: z.array(DirectMessageSummary) });
export type DirectMessageListResponse = z.infer<typeof DirectMessageListResponse>;

/**
 * Response of `GET /direct-messages/people`: every other active person of the workspace, by name, whom the person may
 * open a direct message with. Only the id and the name; never the email.
 */
export const DirectMessagePeopleResponse = z.strictObject({
  people: z.array(z.strictObject({ id: UserId, name: z.string() })),
});
export type DirectMessagePeopleResponse = z.infer<typeof DirectMessagePeopleResponse>;
