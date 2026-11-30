import { ReactionEmoji } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canReact } from "../policy/index.ts";
import { appendEvent, type EventIdConflict } from "./append-event.ts";
import { conversationTalkRefused, type WithConversationTalk } from "./owner-opening.ts";
import { readReactions, writeReaction } from "./reactions.repo.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { findEventBySeq, findLastSeq } from "./rooms.repo.ts";

type ReactionError =
  | RoomNotFound
  | EventIdConflict
  | { code: "not_a_member" }
  | { code: "room_archived" }
  | { code: "invalid_reaction" };

/** ADR-0100: replacing and withdrawing are new immutable events; the projection commits under the same Room lock. */
export async function changeReaction(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger"> & WithConversationTalk,
  auth: AuthContext,
  input: { roomId: string; eventId: string; messageSeq: number; emoji: ReactionEmoji | null },
) {
  if (input.emoji !== null && !ReactionEmoji.safeParse(input.emoji).success)
    return err({ code: "invalid_reaction" } as const);
  return appendEvent<ReactionError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "reaction.changed",
      author: { type: "user", id: auth.userId },
      payload: { messageSeq: input.messageSeq, emoji: input.emoji },
    },
    {
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!access.ok) return access;
        // ADR-0169: a conversation with an agent, while its owner talks to the agent.
        if (await conversationTalkRefused({ ...deps, db: tx }, auth, access.value))
          return err({ code: "room_not_found" } as const);
        if (!canReact(auth, access.value))
          return access.value.archived
            ? err({ code: "room_archived" } as const)
            : err({ code: "not_a_member" } as const);
        const message = await findEventBySeq(tx, auth, input.roomId, input.messageSeq);
        return message?.type === "message.posted" ? ok(undefined) : err({ code: "room_not_found" } as const);
      },
      after: async (tx) => {
        await writeReaction(tx, auth, input, deps.clock.now());
      },
    },
  );
}

export async function listReactions(
  deps: Pick<Deps, "db" | "logger"> & WithConversationTalk,
  auth: AuthContext,
  input: { roomId: string; seqs: number[] },
) {
  return deps.db.transaction(
    async (tx) => {
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
      if (!access.ok) return access;
      if (await conversationTalkRefused({ ...deps, db: tx }, auth, access.value))
        return err({ code: "room_not_found" } as const);
      return ok({
        reactions: await readReactions(tx, auth, input.roomId, input.seqs),
        lastSeq: await findLastSeq(tx, auth, input.roomId),
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
