import { z } from "zod";
import { AgentId, ApprovalId, RoomId, RunId, UserId } from "./ids.ts";

/**
 * Query of `GET /search/messages` (ADR-0125): what the person typed, with its filters (`from:`, `in:`, `after:`,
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
 * Response of `GET /waiting` (ADR-0126): "Waiting on you". What needs the person: approvals they may decide, the
 * soonest to expire first; the runs they asked for that wait on them; the runs they asked for that failed, one item per
 * Room and agent; the direct mentions of them not read nor answered, one item per Room (#1156). Then the updates: replies to them, and
 * mentions of them already read, one item per Room, the most recent first, each with a one-line story; one with
 * `unread` 0 was read already. A direct message with something unread of the other person is one item too (#1161). `needsYou` is the badge's count.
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
  failures: z.array(
    z.strictObject({
      ...Place,
      agent: Agent,
      /** How the most recent one ended; `runId` is that one, which "Retry" launches again (ADR-0040). */
      status: z.enum(["failed", "limit_reached"]),
      runId: RunId,
      count: z.number().int().positive(),
      lastAt: z.iso.datetime(),
    }),
  ),
  /**
   * #1156: the messages that name the person directly, not read nor answered yet, one item per Room: how many, who
   * named them (the most recent first), the first one's seq and the last one's time, never what was written.
   */
  mentions: z.array(
    z.strictObject({
      ...Place,
      firstSeq: z.number().int().positive(),
      count: z.number().int().positive(),
      mentionedBy: z.array(Author).min(1),
      lastAt: z.iso.datetime(),
    }),
  ),
  updates: z.array(
    z.strictObject({
      ...Place,
      /**
       * #1161: the other person, when the line is a direct message's: what they wrote and the person has not read,
       * which leaves once read. `null` for a Room or the person's own conversation.
       */
      directWith: z.strictObject({ id: UserId, name: z.string() }).nullable(),
      /** The Room's last seq, which "Mark all read" reads it up to. */
      lastSeq: z.number().int().min(0),
      firstUnreadSeq: z.number().int().positive().nullable(),
      unread: z.number().int().min(0),
      count: z.number().int().positive(),
      people: z.array(z.string()),
      /** The last steps, the oldest first: who, and the start of what they wrote, as Markdown. */
      story: z.array(z.strictObject({ name: z.string(), text: z.string() })),
      lastAt: z.iso.datetime(),
    }),
  ),
  needsYou: z.number().int().min(0),
  updatesSinceYouLeft: z.number().int().min(0),
});
export type WaitingOnYouResponse = z.infer<typeof WaitingOnYouResponse>;

/** Response of `GET /push` (ADR-0124): whether the server sends browser notifications, and the key to subscribe. */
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
