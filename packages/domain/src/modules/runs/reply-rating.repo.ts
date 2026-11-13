import type { CorrectionReason, ReplyRatingValue } from "@agora/contracts";
import { and, eq, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { replyRating } from "./reply-rating.schema.ts";

export type ReplyRatingView = {
  messageSeq: number;
  rating: ReplyRatingValue | null;
  reason: CorrectionReason | null;
  note: string | null;
  correctionSeq: number | null;
};

const RATINGS = ["up", "down"] as const;
const REASONS = ["wrong_facts", "missed_context", "tone", "other"] as const;
const asRating = (value: string | null) => RATINGS.find((each) => each === value) ?? null;
const asReason = (value: string | null) => REASONS.find((each) => each === value) ?? null;

/** The person's rating of a reply, created or changed in place: one row per reply and person. */
export async function writeReplyRating(
  db: Db | Tx,
  auth: AuthContext,
  input: {
    roomId: string;
    messageSeq: number;
    agentId: string;
    rating: ReplyRatingValue | null;
    reason: CorrectionReason | null;
    note: string | null;
    correctionSeq: number | null;
  },
  at: Date,
) {
  // A rating that is no longer a thumbs down keeps no correction; the message "Redo" posted stays linked.
  const correction =
    input.rating === "down" ? { reason: input.reason, note: input.note } : { reason: null, note: null };
  await db
    .insert(replyRating)
    .values({
      id: uuidv7(at),
      workspaceId: auth.workspaceId,
      roomId: input.roomId,
      messageSeq: input.messageSeq,
      agentId: input.agentId,
      userId: auth.userId,
      rating: input.rating,
      ...correction,
      correctionSeq: input.correctionSeq,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: [replyRating.roomId, replyRating.messageSeq, replyRating.userId],
      set: {
        rating: input.rating,
        ...correction,
        ...(input.correctionSeq !== null && { correctionSeq: input.correctionSeq }),
        updatedAt: at,
      },
    });
}

/** The person's own ratings in the Room; nobody else's. */
export async function listOwnReplyRatings(db: Db | Tx, auth: AuthContext, roomId: string): Promise<ReplyRatingView[]> {
  const rows = await db
    .select({
      messageSeq: replyRating.messageSeq,
      rating: replyRating.rating,
      reason: replyRating.reason,
      note: replyRating.note,
      correctionSeq: replyRating.correctionSeq,
    })
    .from(replyRating)
    .where(
      and(
        inWorkspace(replyRating.workspaceId, auth),
        eq(replyRating.roomId, roomId),
        eq(replyRating.userId, auth.userId),
      ),
    )
    .orderBy(replyRating.messageSeq);
  return rows.map((row) => ({ ...row, rating: asRating(row.rating), reason: asReason(row.reason) }));
}

/** The counts of an agent's ratings in the workspace: never who, nor where. */
export async function countAgentReplyRatings(db: Db | Tx, auth: AuthContext, agentId: string) {
  const [row] = await db
    .select({
      up: sql<number>`count(*) filter (where ${replyRating.rating} = 'up')::int`,
      down: sql<number>`count(*) filter (where ${replyRating.rating} = 'down')::int`,
      wrongFacts: sql<number>`count(*) filter (where ${replyRating.reason} = 'wrong_facts')::int`,
      missedContext: sql<number>`count(*) filter (where ${replyRating.reason} = 'missed_context')::int`,
      tone: sql<number>`count(*) filter (where ${replyRating.reason} = 'tone')::int`,
      other: sql<number>`count(*) filter (where ${replyRating.reason} = 'other')::int`,
      corrections: sql<number>`count(*) filter (where ${replyRating.correctionSeq} is not null)::int`,
    })
    .from(replyRating)
    .where(and(inWorkspace(replyRating.workspaceId, auth), eq(replyRating.agentId, agentId)));
  return {
    up: row?.up ?? 0,
    down: row?.down ?? 0,
    reasons: {
      wrong_facts: row?.wrongFacts ?? 0,
      missed_context: row?.missedContext ?? 0,
      tone: row?.tone ?? 0,
      other: row?.other ?? 0,
    },
    corrections: row?.corrections ?? 0,
  };
}
