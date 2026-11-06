import type { changeReaction } from "@agora/domain";
import type { ProblemInput } from "../http/problem.ts";
import { EVENT_ID_CONFLICT, NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

type ReactionError = Exclude<Awaited<ReturnType<typeof changeReaction>>, { ok: true }>["error"];

const REACTION_PROBLEMS: Record<ReactionError["code"], ProblemInput<400 | 403 | 404 | 409>> = {
  room_not_found: NOT_FOUND,
  not_a_member: { status: 403, code: "forbidden", title: "Forbidden", detail: "Only active members can react." },
  room_archived: ROOM_ARCHIVED,
  event_id_conflict: EVENT_ID_CONFLICT,
  invalid_reaction: { status: 400, code: "validation_failed", title: "Invalid reaction" },
};

export function reactionProblem(error: ReactionError): ProblemInput<400 | 403 | 404 | 409> {
  return REACTION_PROBLEMS[error.code];
}
