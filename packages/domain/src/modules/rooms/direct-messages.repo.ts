import { and, asc, desc, eq, gt, isNotNull, lte, sql } from "drizzle-orm";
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

/** #1161: what the other person wrote in one of the caller's direct messages that the caller has not read yet. */
export type UnreadDirectMessage = {
  roomId: string;
  directKey: string;
  /** The direct message's last seq: how far "Mark all read" reads it. */
  lastSeq: number;
  count: number;
  firstSeq: number;
  lastAt: Date;
  /** The last messages, the most recent first: never more than `steps`. */
  messages: Array<{ authorId: string; text: string }>;
};

/**
 * #1161: per direct message the caller is an active member of, the messages of the other person after the last seq the
 * caller read there: how many, the first one's seq, the last one's time, and the last `steps` of them. One row per
 * direct message, counted in the database, so no limit leaves one out. A direct message read to its end has none.
 */
export async function listUnreadDirectMessagesOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  steps: number,
): Promise<UnreadDirectMessage[]> {
  const byRoom = sql`partition by ${roomEvent.roomId}`;
  const unread = db
    .select({
      roomId: roomEvent.roomId,
      directKey: room.directKey,
      lastSeq: room.lastSeq,
      seq: roomEvent.seq,
      authorId: roomEvent.authorId,
      createdAt: roomEvent.createdAt,
      text: sql<string>`coalesce(${roomEvent.payload} ->> 'text', '')`.as("text"),
      rank: sql<number>`row_number() over (${byRoom} order by ${roomEvent.seq} desc)`.mapWith(Number).as("rank"),
      count: sql<number>`count(*) over (${byRoom})`.mapWith(Number).as("count"),
      firstSeq: sql<number>`min(${roomEvent.seq}) over (${byRoom})`.mapWith(Number).as("first_seq"),
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .innerJoin(roomEvent, and(eq(roomEvent.roomId, room.id), eq(roomEvent.workspaceId, room.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        eq(room.kind, "direct"),
        eq(roomEvent.type, "message.posted"),
        eq(roomEvent.authorType, "user"),
        isNotNull(roomEvent.authorId),
        sql`${roomEvent.authorId} is distinct from ${auth.userId}`,
        gt(roomEvent.seq, roomMember.lastReadSeq),
      ),
    )
    .as("unread");
  const rows = await db
    .select()
    .from(unread)
    .where(lte(unread.rank, steps))
    .orderBy(asc(unread.roomId), desc(unread.seq));
  const found = new Map<string, UnreadDirectMessage>();
  for (const row of rows) {
    const message = { authorId: row.authorId ?? "", text: row.text };
    const known = found.get(row.roomId);
    if (known) {
      known.messages.push(message);
      continue;
    }
    found.set(row.roomId, {
      roomId: row.roomId,
      // The check `room_direct_key_check` keeps a pair on every direct message.
      directKey: row.directKey ?? "",
      lastSeq: row.lastSeq,
      count: row.count,
      firstSeq: row.firstSeq,
      // The rows of a direct message come the most recent first.
      lastAt: row.createdAt,
      messages: [message],
    });
  }
  return [...found.values()];
}
