import { z } from "zod";
import { EventId, RoomId } from "./ids.ts";

// Launch pack: a member's private rating of an agent's reply, and the correction a thumbs down can carry. Not a
// Reaction (#905): a rating is never shown to the Room; only counts reach who sees Usage.

/** What a person thinks of an agent's reply; `null` withdraws the rating (the row stays, ADR-0024). */
export const ReplyRatingValue = z.enum(["up", "down"]);
export type ReplyRatingValue = z.infer<typeof ReplyRatingValue>;

/** The quick options of "What was wrong?". */
export const CorrectionReason = z.enum(["wrong_facts", "missed_context", "tone", "other"]);
export type CorrectionReason = z.infer<typeof CorrectionReason>;

export const CORRECTION_NOTE_MAX = 500;

export const ReplyRatingParam = z.strictObject({ roomId: RoomId, seq: z.coerce.number().int().positive() });

/**
 * Body of `PUT /rooms/:roomId/replies/:seq/rating`. A thumbs down may carry a correction; `askAgain` also posts it in
 * the Room as the rater's message to the same agent, which goes through the normal run path ("Redo").
 */
export const RateReplyBody = z
  .strictObject({
    rating: ReplyRatingValue.nullable(),
    reason: CorrectionReason.optional(),
    note: z
      .string()
      .trim()
      .max(CORRECTION_NOTE_MAX, { error: `Use at most ${CORRECTION_NOTE_MAX} characters.` })
      .optional(),
    /** The `eventId` of the message "Redo" posts; resending it returns the same message. */
    askAgain: z.strictObject({ eventId: EventId }).optional(),
  })
  .superRefine((body, context) => {
    if (body.rating !== "down" && (body.reason !== undefined || body.note || body.askAgain !== undefined))
      context.addIssue({ code: "custom", path: ["rating"], message: "Only a thumbs down carries a correction." });
  });
export type RateReplyBody = z.infer<typeof RateReplyBody>;

/** One rating of the person reading, as they left it. */
export const ReplyRating = z.strictObject({
  messageSeq: z.number().int().positive(),
  rating: ReplyRatingValue.nullable(),
  reason: CorrectionReason.nullable(),
  note: z.string().nullable(),
  /** The message "Redo" posted with the correction, if any. */
  correctionSeq: z.number().int().positive().nullable(),
});
export type ReplyRating = z.infer<typeof ReplyRating>;

/** Response of `GET /rooms/:roomId/replies/ratings`: only the reader's own ratings in the Room. */
export const ReplyRatingsResponse = z.strictObject({ ratings: z.array(ReplyRating) });
export type ReplyRatingsResponse = z.infer<typeof ReplyRatingsResponse>;

/** Response of `GET /agents/:agentId/reply-ratings`: counts only, never who rated nor in which Room. */
export const AgentReplyRatingsResponse = z.strictObject({
  up: z.number().int().nonnegative(),
  down: z.number().int().nonnegative(),
  reasons: z.strictObject({
    wrong_facts: z.number().int().nonnegative(),
    missed_context: z.number().int().nonnegative(),
    tone: z.number().int().nonnegative(),
    other: z.number().int().nonnegative(),
  }),
  corrections: z.number().int().nonnegative(),
});
export type AgentReplyRatingsResponse = z.infer<typeof AgentReplyRatingsResponse>;
