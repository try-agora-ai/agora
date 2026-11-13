import { type CorrectionReason, type ReplyRatingValue, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { canRateReply, canSeeReplyRatings } from "../policy/index.ts";
import { findEventBySeq, requireRoomAccess } from "../rooms/index.ts";
import { countAgentReplyRatings, listOwnReplyRatings, writeReplyRating } from "./reply-rating.repo.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

const REASON_TEXT: Record<CorrectionReason, string> = {
  wrong_facts: "wrong facts",
  missed_context: "missed context",
  tone: "tone",
  other: "other",
};

type RateReplyDeps = Parameters<typeof postMessageAndRequestRuns>[0];

export type RateReplyInput = {
  roomId: string;
  messageSeq: number;
  rating: ReplyRatingValue | null;
  reason?: CorrectionReason | undefined;
  note?: string | undefined;
  /** "Redo": the correction is posted in the Room as the rater's message to the same agent. */
  askAgain?: { eventId: string } | undefined;
};

/**
 * Launch pack: an active member rates an agent's reply, privately, and may change or withdraw it. A thumbs down may
 * carry a correction; with `askAgain`, the correction is posted in the Room as the person's own message mentioning
 * the agent, so the normal run path answers it, and the memory maintainer reads it as a person's message, the only
 * evidence it admits (ADR-0116). "Just note it" keeps the correction private: it never becomes Room memory, since the
 * Room never saw it. Anyone who does not read the Room, or a seq that is not an agent's reply, gets `room_not_found`.
 */
/** The first words of a reply, without Markdown marks, to name it in the Room. */
function openingOf(text: string): string {
  const plain = text
    .replace(/[#>*_`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 60 ? `${plain.slice(0, 60).trimEnd()}…` : plain;
}

export async function rateReply(deps: RateReplyDeps, auth: AuthContext, input: RateReplyInput) {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (!canRateReply(auth, access.value)) return err({ code: "not_a_member" } as const);
  const reply = await findEventBySeq(deps.db, auth, input.roomId, input.messageSeq);
  if (reply?.type !== "message.posted" || reply.author.type !== "agent")
    return err({ code: "room_not_found" } as const);
  const agentId = reply.author.id;
  const down = input.rating === "down";
  const note = (down && input.note?.trim()) || null;
  const reason = down ? (input.reason ?? null) : null;
  const write = (correctionSeq: number | null) =>
    writeReplyRating(
      deps.db,
      auth,
      {
        roomId: input.roomId,
        messageSeq: input.messageSeq,
        agentId,
        rating: input.rating,
        reason,
        note,
        correctionSeq,
      },
      deps.clock.now(),
    );
  await write(null);
  deps.logger.info("reply rated", {
    roomId: toPublicId("room", input.roomId),
    rating: input.rating ?? "withdrawn",
    ...(reason !== null && { reason }),
    askAgain: down && input.askAgain !== undefined,
  });
  if (!down || input.askAgain === undefined) return ok({ correctionSeq: null });

  const agent = (await findAgentSummaries(deps.db, auth, [agentId])).get(agentId);
  if (!agent) return err({ code: "ask_again_refused", cause: "mention_not_available" } as const);
  const mention = `@${agent.name}`;
  const text = [
    // Read by people in the Room, so no seq: the start of the rated reply says which one; the rating row links them
    // (`correctionSeq`).
    `${mention} Please redo your reply that starts "${openingOf(reply.payload.text)}"`,
    reason !== null ? `What was wrong: ${REASON_TEXT[reason]}.` : null,
    note,
  ]
    .filter((part) => part !== null)
    .join(" ");
  const posted = await postMessageAndRequestRuns(deps, auth, {
    roomId: input.roomId,
    eventId: input.askAgain.eventId,
    text,
    mentions: [{ type: "agent", id: agentId }],
    mentionSpans: [{ type: "agent", id: agentId, start: 0, end: mention.length }],
  });
  if (!posted.ok) return err({ code: "ask_again_refused", cause: posted.error.code } as const);
  await write(posted.value.event.seq);
  return ok({ correctionSeq: posted.value.event.seq });
}

/** The reader's own ratings in the Room, for the thumbs they see; whoever does not read the Room gets 404. */
export async function listOwnRatings(deps: Pick<Deps, "db" | "logger">, auth: AuthContext, input: { roomId: string }) {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  return ok(await listOwnReplyRatings(deps.db, auth, input.roomId));
}

/** The counts of an agent's ratings, for who sees Usage; anyone else, or an agent of another workspace, gets 404. */
export async function readAgentReplyRatings(deps: Pick<Deps, "db">, auth: AuthContext, input: { agentId: string }) {
  if (!canSeeReplyRatings(auth)) return err({ code: "agent_not_found" } as const);
  const agent = (await findAgentSummaries(deps.db, auth, [input.agentId])).get(input.agentId);
  if (!agent) return err({ code: "agent_not_found" } as const);
  return ok(await countAgentReplyRatings(deps.db, auth, input.agentId));
}
