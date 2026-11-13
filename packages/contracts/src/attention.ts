import { z } from "zod";
import { AgentId, ApprovalId, RoomId, UserId } from "./ids.ts";

/**
 * Query of `GET /search/messages` (ADR-0118): what the person typed, with its filters (`from:`, `in:`, `after:`,
 * `before:`, `on:`, `is:agent`, `is:person`).
 */
export const MessageSearchQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .min(2, { error: "Type at least 2 characters." })
    .max(200, { error: "Use at most 200 characters." }),
});
export type MessageSearchQuery = z.infer<typeof MessageSearchQuery>;

const Author = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("user"), id: UserId, name: z.string() }),
  z.strictObject({ type: z.literal("agent"), id: AgentId, name: z.string() }),
]);

/** Response of `GET /search/messages`: the messages found in the Rooms the person reads, the most recent first. */
export const MessageSearchResponse = z.strictObject({
  messages: z.array(
    z.strictObject({
      roomId: RoomId,
      roomName: z.string(),
      roomArchived: z.boolean(),
      seq: z.number().int().positive(),
      author: Author,
      createdAt: z.iso.datetime(),
      snippet: z.string(),
    }),
  ),
});
export type MessageSearchResponse = z.infer<typeof MessageSearchResponse>;

/** A Room by its name, or `null` for the person's own conversation, which has none to show. */
const Place = { roomId: RoomId, roomName: z.string().nullable() };
const Agent = z.strictObject({ id: AgentId, name: z.string() });

/**
 * Response of `GET /waiting` (ADR-0119): "Waiting on you". Approvals the person may decide, the soonest to expire
 * first; the runs they asked for that wait on them; mentions of them and the runs they asked for that ended, the most
 * recent first, each saying whether it was seen. `unread` is the badge's count.
 */
export const WaitingOnYouResponse = z.strictObject({
  approvals: z.array(
    z.strictObject({
      ...Place,
      approvalId: ApprovalId,
      agent: Agent,
      requestedBy: z.strictObject({ id: UserId, name: z.string() }),
      toolName: z.string().nullable(),
      operation: z.string(),
      createdAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    }),
  ),
  agentsWaiting: z.array(
    z.strictObject({
      ...Place,
      approvalId: ApprovalId,
      agent: Agent,
      kind: z.enum(["write", "account"]),
      toolName: z.string().nullable(),
      operation: z.string(),
      createdAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    }),
  ),
  mentions: z.array(
    z.strictObject({
      ...Place,
      seq: z.number().int().positive(),
      author: Author,
      snippet: z.string(),
      createdAt: z.iso.datetime(),
      unread: z.boolean(),
    }),
  ),
  finishedRuns: z.array(
    z.strictObject({
      ...Place,
      seq: z.number().int().positive(),
      agent: Agent,
      status: z.enum(["replied", "failed", "limit_reached"]),
      snippet: z.string().nullable(),
      createdAt: z.iso.datetime(),
      unread: z.boolean(),
    }),
  ),
  unread: z.number().int().min(0),
});
export type WaitingOnYouResponse = z.infer<typeof WaitingOnYouResponse>;

/** Response of `GET /push` (ADR-0117): whether the server sends browser notifications, and the key to subscribe. */
export const PushSettingsResponse = z.discriminatedUnion("available", [
  z.strictObject({ available: z.literal(false) }),
  z.strictObject({ available: z.literal(true), publicKey: z.string(), subscriptions: z.number().int().min(0) }),
]);
export type PushSettingsResponse = z.infer<typeof PushSettingsResponse>;

/**
 * Body of `POST /push/subscriptions`: the browser's `PushSubscription` as `toJSON()` gives it. Only an `https`
 * endpoint: the push services all are, and nothing else is sent to.
 */
export const PushSubscriptionBody = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(256) }),
});
export type PushSubscriptionBody = z.infer<typeof PushSubscriptionBody>;

/** Body of `DELETE /push/subscriptions`: the endpoint of the browser that turns notifications off. */
export const PushUnsubscribeBody = z.strictObject({ endpoint: z.string().min(1).max(2048) });
export type PushUnsubscribeBody = z.infer<typeof PushUnsubscribeBody>;
