import { and, eq, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { room, roomEvent, roomMember } from "./rooms.schema.ts";

/**
 * ADR-0135: the pair of a direct message, its two people's ids in a fixed order, so either side writes the same key.
 * Each side is a bare uuid, which has no `:`.
 */
export const directKeyOf = (one: string, other: string): string =>
  (one < other ? [one, other] : [other, one]).join(":");

/** ADR-0135: the other person of the pair `key`, seen by `userId`, who is one of the two. */
export function otherOfDirectKey(key: string, userId: string): string {
  const [first, second] = key.split(":");
  if (!first || !second) throw new Error("room.direct_key is not a pair");
  return first === userId ? second : first;
}

/**
 * ADR-0135: writes the direct message of the pair, unless the workspace has it already; its id when written. The
 * unique pair decides two openings at once: the second waits for the first and writes nothing.
 */
export async function insertDirectMessage(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; createdAt: Date; directKey: string },
): Promise<string | undefined> {
  const [row] = await tx
    .insert(room)
    // The name is never shown: each person sees the other's name. It stays empty, out of every read of Rooms.
    .values({ ...values, name: "", kind: "direct", workspaceId: auth.workspaceId, createdBy: auth.userId })
    .onConflictDoNothing({ target: [room.workspaceId, room.directKey] })
    .returning({ id: room.id });
  return row?.id;
}

/** ADR-0135: the direct message of the pair in the caller's workspace, if there is one. */
export async function findDirectMessage(
  db: Db | Tx,
  auth: AuthContext,
  directKey: string,
): Promise<{ id: string; createdAt: Date } | undefined> {
  const [row] = await db
    .select({ id: room.id, createdAt: room.createdAt })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.kind, "direct"), eq(room.directKey, directKey)));
  return row;
}

/** ADR-0135: a direct message of the caller, as their list reads it. */
export type DirectMessageRow = {
  id: string;
  directKey: string;
  /** Its last message, or its creation before any. */
  lastActivityAt: Date;
  /** The other's messages after the last seq the caller read. */
  unread: number;
};

/**
 * ADR-0135: the caller's direct messages, through their active membership, the most recent activity first. One the
 * other person opened shows only from its first message: an empty one is the opener's alone. `opening`: the one the
 * caller is opening now, which they see whoever opened it.
 */
export async function listDirectMessagesOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  opening?: string,
): Promise<DirectMessageRow[]> {
  const messages = sql`from ${roomEvent}
    where ${roomEvent.workspaceId} = ${room.workspaceId}
      and ${roomEvent.roomId} = ${room.id}
      and ${roomEvent.type} = 'message.posted'`;
  const lastMessageAt = sql<Date | null>`(select max(${roomEvent.createdAt}) ${messages})`;
  const rows = await db
    .select({
      id: room.id,
      directKey: room.directKey,
      createdAt: room.createdAt,
      createdBy: room.createdBy,
      lastMessageAt: lastMessageAt.mapWith((value: string | Date | null) => (value === null ? null : new Date(value))),
      // Read through (room_id, seq): only the events after the last one the person read.
      unread: sql<number>`(select count(*) ${messages}
        and ${roomEvent.seq} > ${roomMember.lastReadSeq}
        and ${roomEvent.authorId} is distinct from ${auth.userId})`.mapWith(Number),
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        eq(room.kind, "direct"),
        opening === undefined ? undefined : eq(room.id, opening),
      ),
    );
  return rows
    .filter((row) => opening !== undefined || row.createdBy === auth.userId || row.lastMessageAt !== null)
    .map((row) => ({
      id: row.id,
      // The check `room_direct_key_check` keeps a pair on every direct message.
      directKey: row.directKey ?? "",
      lastActivityAt: row.lastMessageAt ?? row.createdAt,
      unread: row.unread,
    }))
    .sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime() || (a.id < b.id ? 1 : -1));
}
