import { AgentReactionEmoji, ReactionEmoji } from "@agora/contracts";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { messageReaction, roomEvent } from "./rooms.schema.ts";

export async function writeReaction(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; messageSeq: number; emoji: ReactionEmoji | null },
  now: Date,
) {
  await tx
    .insert(messageReaction)
    .values({ id: uuidv7(now), workspaceId: auth.workspaceId, userId: auth.userId, ...input, createdAt: now })
    .onConflictDoUpdate({
      target: [messageReaction.workspaceId, messageReaction.roomId, messageReaction.messageSeq, messageReaction.userId],
      set: { emoji: input.emoji },
    });
}

export async function readReactions(db: Db | Tx, auth: AuthContext, roomId: string, seqs: number[]) {
  const rows = await db
    .select({ messageSeq: messageReaction.messageSeq, userId: messageReaction.userId, emoji: messageReaction.emoji })
    .from(messageReaction)
    .where(
      and(
        inWorkspace(messageReaction.workspaceId, auth),
        eq(messageReaction.roomId, roomId),
        inArray(messageReaction.messageSeq, seqs),
        isNotNull(messageReaction.emoji),
      ),
    )
    .orderBy(asc(messageReaction.messageSeq), asc(messageReaction.userId));
  const people = rows.map((row) => {
    const emoji = ReactionEmoji.safeParse(row.emoji);
    if (!emoji.success) throw new Error("Invalid stored reaction");
    return { messageSeq: row.messageSeq, userId: row.userId, emoji: emoji.data };
  });
  const target = sql<number>`(${roomEvent.payload}->>'messageSeq')::bigint`;
  const agents = await db
    .selectDistinctOn([target, roomEvent.authorId], {
      messageSeq: target,
      agentId: sql<string>`${roomEvent.authorId}`,
      payload: roomEvent.payload,
    })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "reaction.changed"),
        eq(roomEvent.authorType, "agent"),
        inArray(target, seqs),
      ),
    )
    .orderBy(target, roomEvent.authorId, desc(roomEvent.seq));
  return [
    ...people,
    ...agents.map((row) => {
      const payload = AgentReactionEmoji.parse(Object.getOwnPropertyDescriptor(row.payload, "emoji")?.value);
      return { messageSeq: Number(row.messageSeq), agentId: row.agentId, emoji: payload };
    }),
  ];
}
