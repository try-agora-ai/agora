import {
  AgentReactionEmoji,
  type AttachmentKind,
  CallEndReason,
  CallPlatform,
  ChangeReactionBody,
  MemoryKind,
  ReactionEmoji,
  StoredAttachmentRefs,
  StoredMemoryCitation,
} from "@agora/contracts";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { RoomKind } from "../policy/index.ts";
import {
  type AgentChangeType,
  type CollectionChangeType,
  isRunCancellation,
  isRunLimit,
  type MemberAccessChangeType,
  type MemberChangeType,
  type Mention,
  type MentionSpan,
  type MessageCitation,
  type ProposedItem,
  type RoomEvent,
  type RoomEventAuthor,
  type RunStatus,
  type StoppedAction,
} from "./room-event.ts";
import { room, roomAgent, roomEvent, roomMember } from "./rooms.schema.ts";

export type RoomRole = "admin" | "member";
/**
 * Every read below takes only `active` rows, but the caller's own membership (`findRoomWithMembership`,
 * `findMembership`), which also reads a `suspended` one (#304): the policy decides what a suspended member may do. A
 * `removed` row is the record of a past participation (ADR-0024).
 */
type RoomMemberStatus = "active" | "suspended";

export type RoomView = { id: string; name: string; createdAt: Date };
export type Membership = { role: RoomRole; status: RoomMemberStatus };

const asRole = (role: string): RoomRole => {
  // The check constraint on room_member.role allows only these two.
  if (role === "admin" || role === "member") return role;
  throw new Error(`room_member.role has an unknown value: ${role}`);
};

const asStatus = (status: string): RoomMemberStatus => {
  if (status === "active" || status === "suspended") return status;
  throw new Error(`room_member.status has an unknown value: ${status}`);
};

export async function insertRoom(
  tx: Tx,
  auth: AuthContext,
  values: {
    id: string;
    name: string;
    createdAt: Date;
    isDefault?: boolean;
    kind?: "room" | "personal";
    agentId?: string;
  },
): Promise<RoomView & { agentId: string | null }> {
  const [row] = await tx
    .insert(room)
    .values({ ...values, workspaceId: auth.workspaceId, createdBy: auth.userId })
    .returning({ id: room.id, name: room.name, createdAt: room.createdAt, agentId: room.agentId });
  if (!row) throw new Error("insert into room returned no row");
  return row;
}

export async function insertMember(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; userId: string; role: RoomRole; status: RoomMemberStatus; createdAt: Date },
): Promise<void> {
  await tx.insert(roomMember).values({ ...values, workspaceId: auth.workspaceId });
}

const isLive = inArray(roomMember.status, ["active", "suspended"]);

const asKind = (kind: string): RoomKind => {
  if (kind === "room" || kind === "personal" || kind === "direct") return kind;
  throw new Error(`room.kind has an unknown value: ${kind}`);
};

/**
 * ADR-0086: a Room of the product, not a personal conversation. Every list and search of Rooms takes only these; a
 * personal conversation is read only by its owner, through `findRoomWithMembership` and the conversations' reads.
 */
export const isSharedRoom = eq(room.kind, "room");

/**
 * ADR-0086: the Room as the policy reads it: a Room of the product, or a personal conversation kept (not deleted)
 * that only its member reads. A deleted conversation reads as none, for its owner too.
 */
const isKept = isNull(room.deletedAt);

/**
 * The Room in the caller's workspace and the caller's membership in it, active or suspended (#304); `null` when not
 * a member. #365: `lastSeq` comes in the same statement, so a suspension that the membership read does not show has
 * a seq above it.
 */
export async function findRoomWithMembership(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<
  | {
      room: RoomView;
      membership: Membership | null;
      lastSeq: number;
      archived: boolean;
      isDefault: boolean;
      kind: RoomKind;
      conversationAgentId?: string;
    }
  | undefined
> {
  const [row] = await db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      lastSeq: room.lastSeq,
      archivedAt: room.archivedAt,
      isDefault: room.isDefault,
      kind: room.kind,
      agentId: room.agentId,
      role: roomMember.role,
      status: roomMember.status,
    })
    .from(room)
    .leftJoin(
      roomMember,
      and(
        eq(roomMember.roomId, room.id),
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        isLive,
      ),
    )
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), isKept))
    .limit(1);
  if (!row) return undefined;
  const membership = row.role && row.status ? { role: asRole(row.role), status: asStatus(row.status) } : null;
  return {
    room: { id: row.id, name: row.name, createdAt: row.createdAt },
    membership,
    lastSeq: row.lastSeq,
    // #439: read with the membership, under the same lock when the caller holds it.
    archived: row.archivedAt !== null,
    isDefault: row.isDefault,
    // ADR-0086, ADR-0135: `decideRoomAccess` lets only the active members read a kind other than a Room.
    kind: asKind(row.kind),
    ...(row.agentId !== null && { conversationAgentId: row.agentId }),
  };
}

/**
 * `findRoomWithMembership` for several people of the caller's workspace in one statement (#517): the memberships,
 * active or suspended, by user id; someone absent from the map is not a member. Each person is still decided by the
 * policy on their own.
 */
export async function findRoomWithMemberships(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  userIds: string[],
): Promise<
  | {
      room: RoomView;
      memberships: Map<string, Membership>;
      lastSeq: number;
      archived: boolean;
      isDefault: boolean;
      kind: RoomKind;
    }
  | undefined
> {
  const rows = await db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      lastSeq: room.lastSeq,
      archivedAt: room.archivedAt,
      isDefault: room.isDefault,
      kind: room.kind,
      userId: roomMember.userId,
      role: roomMember.role,
      status: roomMember.status,
    })
    .from(room)
    .leftJoin(
      roomMember,
      and(
        eq(roomMember.roomId, room.id),
        inWorkspace(roomMember.workspaceId, auth),
        inArray(roomMember.userId, userIds),
        isLive,
      ),
    )
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), isKept));
  const [first] = rows;
  if (!first) return undefined;
  const memberships = new Map<string, Membership>();
  for (const row of rows) {
    if (row.userId && row.role && row.status)
      memberships.set(row.userId, { role: asRole(row.role), status: asStatus(row.status) });
  }
  return {
    room: { id: first.id, name: first.name, createdAt: first.createdAt },
    memberships,
    lastSeq: first.lastSeq,
    archived: first.archivedAt !== null,
    isDefault: first.isDefault,
    kind: asKind(first.kind),
  };
}

/** #365: whether `userId` was suspended in the Room after `seq`, by a `member.suspended` of theirs in its log. */
export async function wasSuspendedAfter(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; userId: string; seq: number },
): Promise<boolean> {
  const [row] = await tx
    .select({ seq: roomEvent.seq })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        gt(roomEvent.seq, input.seq),
        eq(roomEvent.type, "member.suspended"),
        eq(sql`${roomEvent.payload}->>'userId'`, input.userId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The Rooms the caller is a member of, the most recent activity first (for now, the creation). `mentioned`: a message
 * after the last seq they saw mentions them, written by someone else (#17); or, #388, the reply of a run they asked
 * for, or the line of its failure or of its limit, is there. #304: a Room they are suspended in comes too, marked, and
 * never mentioned: nothing of it reaches them.
 */
export async function listRoomsOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  archived: boolean,
): Promise<Array<RoomView & { mentioned: boolean; suspended: boolean }>> {
  const mention = JSON.stringify([{ type: "user", id: auth.userId }]);
  return db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      // Read through (room_id, seq): only the events after the last one the person saw.
      mentioned: sql<boolean>`${roomMember.status} = 'active' and exists (
        select 1 from ${roomEvent}
        where ${roomEvent.workspaceId} = ${roomMember.workspaceId}
          and ${roomEvent.roomId} = ${roomMember.roomId}
          and ${roomEvent.seq} > ${roomMember.lastReadSeq}
          and (
            (${roomEvent.type} = 'message.posted'
              and ${roomEvent.authorId} is distinct from ${auth.userId}
              and ${roomEvent.payload} -> 'mentions' @> ${mention}::jsonb)
            or (${roomEvent.type} = 'message.posted'
              and ${roomEvent.authorType} = 'agent'
              and ${roomEvent.payload} ->> 'requestedBy' = ${auth.userId})
            or (${roomEvent.type} = 'run.state_changed'
              and ${roomEvent.payload} ->> 'status' in ('failed', 'limit_reached')
              and ${roomEvent.payload} ->> 'requestedBy' = ${auth.userId})
          )
      )`,
      suspended: sql<boolean>`${roomMember.status} = 'suspended'`,
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        isLive,
        isSharedRoom,
        // #439: the archived Rooms only in the person's Archived list.
        archived ? isNotNull(room.archivedAt) : isNull(room.archivedAt),
      ),
    )
    .orderBy(desc(room.createdAt), desc(room.id));
}

/** ADR-0123: the names of the Rooms of `roomIds` in the caller's workspace; one of another workspace is left out. */
export async function findRoomNames(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomIds: string[],
): Promise<Map<string, string>> {
  if (roomIds.length === 0) return new Map();
  const rows = await db
    .select({ id: room.id, name: room.name })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), inArray(room.id, roomIds)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/**
 * ADR-0126: the Rooms, and personal conversations, the caller is an active member of now, not archived nor deleted,
 * with the last seq they saw and the Room's last seq: where something can wait on them. ADR-0135: not the direct
 * messages, where no agent runs and no mention is apart: #1161 reads them by `listUnreadDirectMessagesOfCaller`.
 */
export async function listActiveRoomsOfCaller(
  db: Db | Tx,
  auth: AuthContext,
): Promise<
  Array<{ id: string; name: string; personal: boolean; lastReadSeq: number; lastSeq: number; role: RoomRole }>
> {
  const rows = await db
    .select({
      id: room.id,
      name: room.name,
      kind: room.kind,
      lastReadSeq: roomMember.lastReadSeq,
      lastSeq: room.lastSeq,
      role: roomMember.role,
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        ne(room.kind, "direct"),
        isKept,
        isNull(room.archivedAt),
      ),
    )
    .orderBy(asc(room.id));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    personal: row.kind === "personal",
    lastReadSeq: row.lastReadSeq,
    lastSeq: row.lastSeq,
    role: asRole(row.role),
  }));
}

/** ADR-0126: what in a Room is for the caller: a message mentioning them, or the end of a run they asked for. */
export type CallerAttentionEvent = {
  roomId: string;
  seq: number;
  createdAt: Date;
  /** After the last seq they saw in the Room: what the "@" of the list marks (#17, #388). */
  unread: boolean;
} & (
  | { kind: "mention"; author: { type: "user" | "agent"; id: string }; text: string }
  | { kind: "run_end"; agentId: string; status: "replied"; text: string | null }
  | { kind: "run_end"; agentId: string; status: "failed" | "limit_reached"; runId: string; text: null }
);

/**
 * ADR-0126: the events of `rooms` that are for the caller, as the "@" of the list counts them (`listRoomsOfCaller`):
 * a message after the last seq they saw that mentions them, written by someone else, and the reply, the failure or the
 * limit of a run they asked for; plus, already seen, those since `since`. The most recent first.
 */
export async function listAttentionEventsOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  input: { rooms: Array<{ id: string; lastReadSeq: number }>; since: Date; limit: number },
): Promise<CallerAttentionEvent[]> {
  if (input.rooms.length === 0) return [];
  const mention = JSON.stringify([{ type: "user", id: auth.userId }]);
  const lastRead = sql`case ${roomEvent.roomId} ${sql.join(
    input.rooms.map((each) => sql`when ${each.id}::uuid then ${each.lastReadSeq}::bigint`),
    sql` `,
  )} else 0 end`;
  const mentions = sql`(${roomEvent.type} = 'message.posted'
    and ${roomEvent.authorId} is distinct from ${auth.userId}
    and ${roomEvent.payload} -> 'mentions' @> ${mention}::jsonb)`;
  const replies = sql`(${roomEvent.type} = 'message.posted'
    and ${roomEvent.authorType} = 'agent'
    and ${roomEvent.payload} ->> 'requestedBy' = ${auth.userId})`;
  const failures = sql`(${roomEvent.type} = 'run.state_changed'
    and ${roomEvent.payload} ->> 'status' in ('failed', 'limit_reached')
    and ${roomEvent.payload} ->> 'requestedBy' = ${auth.userId})`;
  const rows = await db
    .select({
      roomId: roomEvent.roomId,
      seq: roomEvent.seq,
      type: roomEvent.type,
      authorType: roomEvent.authorType,
      authorId: roomEvent.authorId,
      text: sql<string | null>`${roomEvent.payload} ->> 'text'`,
      status: sql<string | null>`${roomEvent.payload} ->> 'status'`,
      runAgentId: sql<string | null>`${roomEvent.payload} ->> 'agentId'`,
      runId: sql<string | null>`${roomEvent.payload} ->> 'runId'`,
      createdAt: roomEvent.createdAt,
      unread: sql<boolean>`${roomEvent.seq} > ${lastRead}`,
      mentioned: sql<boolean>`${mentions}`,
    })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        inArray(
          roomEvent.roomId,
          input.rooms.map((each) => each.id),
        ),
        or(sql`${roomEvent.seq} > ${lastRead}`, gte(roomEvent.createdAt, input.since)),
        or(mentions, replies, failures),
      ),
    )
    .orderBy(desc(roomEvent.createdAt), desc(roomEvent.seq))
    .limit(input.limit);
  return rows.flatMap((row): CallerAttentionEvent[] => {
    const base = { roomId: row.roomId, seq: row.seq, createdAt: row.createdAt, unread: row.unread };
    const { text } = row;
    if (row.type === "message.posted" && row.mentioned && row.authorId !== null) {
      const type = row.authorType === "agent" ? "agent" : "user";
      return [{ ...base, kind: "mention", author: { type, id: row.authorId }, text: text ?? "" }];
    }
    if (row.type === "message.posted" && row.authorType === "agent" && row.authorId !== null) {
      return [{ ...base, kind: "run_end", agentId: row.authorId, status: "replied", text }];
    }
    const { status, runAgentId: agentId, runId } = row;
    if (
      row.type === "run.state_changed" &&
      typeof agentId === "string" &&
      typeof runId === "string" &&
      (status === "failed" || status === "limit_reached")
    ) {
      return [{ ...base, kind: "run_end", agentId, status, runId, text: null }];
    }
    return [];
  });
}

/**
 * #1156: per Room of `rooms`, the messages that mention the caller, by someone else, after the last seq they read
 * there and with no message of theirs after it: how many, the first one's seq, the last one's time, and who wrote
 * them, the most recent first. One row per Room, so none is left out by a limit.
 */
export async function listPendingMentionsOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  rooms: Array<{ id: string; lastReadSeq: number }>,
): Promise<
  Array<{
    roomId: string;
    count: number;
    firstSeq: number;
    lastAt: Date;
    authors: Array<{ type: "user" | "agent"; id: string }>;
  }>
> {
  if (rooms.length === 0) return [];
  const mention = JSON.stringify([{ type: "user", id: auth.userId }]);
  const lastRead = sql`case ${roomEvent.roomId} ${sql.join(
    rooms.map((each) => sql`when ${each.id}::uuid then ${each.lastReadSeq}::bigint`),
    sql` `,
  )} else 0 end`;
  const own = alias(roomEvent, "own");
  const rows = await db
    .select({
      roomId: roomEvent.roomId,
      count: sql<number>`count(*)`.mapWith(Number),
      firstSeq: sql<number>`min(${roomEvent.seq})`.mapWith(Number),
      lastAt: sql<Date>`max(${roomEvent.createdAt})`.mapWith(roomEvent.createdAt),
      authors: sql<
        string[]
      >`array_agg(${roomEvent.authorType} || ':' || ${roomEvent.authorId} order by ${roomEvent.seq} desc)`,
    })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        inArray(
          roomEvent.roomId,
          rooms.map((each) => each.id),
        ),
        eq(roomEvent.type, "message.posted"),
        isNotNull(roomEvent.authorId),
        sql`${roomEvent.authorId} is distinct from ${auth.userId}`,
        sql`${roomEvent.payload} -> 'mentions' @> ${mention}::jsonb`,
        sql`${roomEvent.seq} > ${lastRead}`,
        // Answered: the person wrote in the Room after it.
        notExists(
          db
            .select({ seq: own.seq })
            .from(own)
            .where(
              and(
                eq(own.workspaceId, roomEvent.workspaceId),
                eq(own.roomId, roomEvent.roomId),
                eq(own.type, "message.posted"),
                eq(own.authorType, "user"),
                eq(own.authorId, auth.userId),
                gt(own.seq, roomEvent.seq),
              ),
            ),
        ),
      ),
    )
    .groupBy(roomEvent.roomId)
    .orderBy(desc(sql`max(${roomEvent.createdAt})`), asc(roomEvent.roomId));
  return rows.map((row) => ({
    roomId: row.roomId,
    count: row.count,
    firstSeq: row.firstSeq,
    lastAt: row.lastAt,
    authors: [...new Set(row.authors)].map((each) => {
      const [type = "", id = ""] = each.split(":");
      return { type: type === "agent" ? ("agent" as const) : ("user" as const), id };
    }),
  }));
}

/** The Room's name in the caller's workspace; none when it is not one of its Rooms. */
export async function findRoomName(db: Db | Tx, auth: AuthContext, roomId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ name: room.name })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .limit(1);
  return row?.name;
}

export async function listMembers(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<Array<{ userId: string; role: RoomRole }>> {
  const rows = await db
    .select({ userId: roomMember.userId, role: roomMember.role })
    .from(roomMember)
    .where(
      and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), eq(roomMember.status, "active")),
    )
    .orderBy(asc(roomMember.createdAt), asc(roomMember.id));
  return rows.map((row) => ({ userId: row.userId, role: asRole(row.role) }));
}

/** #303: the people in the Room, active or suspended: those "Add people" does not offer. */
export async function listParticipantIds(db: Db, auth: AuthContext, roomId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: roomMember.userId })
    .from(roomMember)
    .where(and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), isLive));
  return rows.map((row) => row.userId);
}

/**
 * #310: the people active or suspended in the Room (#304), the oldest first, each with their status: who the Members
 * panel shows. Who the Room's agents, its permissions or its candidates count reads `listMembers`.
 */
export async function listLiveMembers(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<Array<{ userId: string; role: RoomRole; status: RoomMemberStatus }>> {
  const rows = await db
    .select({ userId: roomMember.userId, role: roomMember.role, status: roomMember.status })
    .from(roomMember)
    .where(and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), isLive))
    .orderBy(asc(roomMember.createdAt), asc(roomMember.id));
  return rows.map((row) => ({ userId: row.userId, role: asRole(row.role), status: asStatus(row.status) }));
}

/**
 * #301: the people active in the Room, the oldest first: those the Room's permissions must all be readable by. A
 * suspended or removed member is not among them. Read under the Room's lock, so nobody joins in the meantime.
 */
export async function listActiveMemberIds(tx: Db | Tx, auth: WorkspaceScope, roomId: string): Promise<string[]> {
  const rows = await tx
    .select({ userId: roomMember.userId })
    .from(roomMember)
    .where(
      and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), eq(roomMember.status, "active")),
    )
    .orderBy(asc(roomMember.createdAt), asc(roomMember.id));
  return rows.map((row) => row.userId);
}

const activeMember = (auth: AuthContext, roomId: string, userId: string) =>
  and(
    inWorkspace(roomMember.workspaceId, auth),
    eq(roomMember.roomId, roomId),
    eq(roomMember.userId, userId),
    eq(roomMember.status, "active"),
  );

const liveMember = (auth: WorkspaceScope, roomId: string, userId: string) =>
  and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), eq(roomMember.userId, userId), isLive);

/**
 * A person's membership in the Room, active or suspended (#304), read in the transaction that holds the Room's lock.
 */
export async function findMembership(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
  userId: string,
): Promise<Membership | null> {
  const [row] = await db
    .select({ role: roomMember.role, status: roomMember.status })
    .from(roomMember)
    .where(liveMember(auth, roomId, userId));
  return row ? { role: asRole(row.role), status: asStatus(row.status) } : null;
}

/** How many active admins the Room has. Only meaningful under the Room's lock, where nobody else changes it. */
export async function countAdmins(tx: Tx, auth: AuthContext, roomId: string): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(roomMember)
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.roomId, roomId),
        eq(roomMember.role, "admin"),
        eq(roomMember.status, "active"),
      ),
    );
  return row?.count ?? 0;
}

export async function updateMemberRole(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userId: string,
  role: RoomRole,
): Promise<void> {
  await tx
    .update(roomMember)
    .set({ role })
    .where(activeMember(auth, roomId, userId));
}

/**
 * Ends the participation, active or suspended (#304), by marking the row, never deleting it (ADR-0024);
 * `member.removed` tells the Room.
 */
export async function markMemberRemoved(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userId: string,
  removedAt: Date,
): Promise<void> {
  await tx
    .update(roomMember)
    .set({ status: "removed", removedAt, suspendedAt: null })
    .where(liveMember(auth, roomId, userId));
}

/**
 * #304: suspends the active member for lacking access to Collections the Room requires; `false` when they were not
 * active. The role stays: a suspended admin is an admin again on return (#3, P8).
 */
export async function markMemberSuspended(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userId: string,
  suspendedAt: Date,
): Promise<boolean> {
  const rows = await tx
    .update(roomMember)
    .set({ status: "suspended", suspendedAt })
    .where(activeMember(auth, roomId, userId))
    .returning({ id: roomMember.id });
  return rows.length > 0;
}

/** #304: makes the suspended member active again, with the role they had; `false` when they were not suspended. */
export async function markMemberReinstated(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx
    .update(roomMember)
    .set({ status: "active", suspendedAt: null })
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.roomId, roomId),
        eq(roomMember.userId, userId),
        eq(roomMember.status, "suspended"),
      ),
    )
    .returning({ id: roomMember.id });
  return rows.length > 0;
}

/**
 * The Rooms the person is a member of, active or suspended (#304), by id: the order a removal locks them in, so two
 * never deadlock. With `status`, only those where they are so.
 */
export async function listRoomIdsOfPerson(
  tx: Tx,
  auth: AuthContext,
  userId: string,
  status?: RoomMemberStatus,
): Promise<string[]> {
  const rows = await tx
    .select({ roomId: roomMember.roomId })
    .from(roomMember)
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, userId),
        status ? eq(roomMember.status, status) : isLive,
      ),
    )
    .orderBy(asc(roomMember.roomId));
  return rows.map((row) => row.roomId);
}

/** #304: every Room of the caller's workspace, by id: the order the reconciliation of access locks them in. */
export async function listRoomIdsOfWorkspace(db: Db | Tx, auth: AuthContext): Promise<string[]> {
  const rows = await db
    .select({ id: room.id })
    .from(room)
    .where(inWorkspace(room.workspaceId, auth))
    .orderBy(asc(room.id));
  return rows.map((row) => row.id);
}

/** The member who joined the Room first, if anyone is left in it. */
export async function findOldestMember(tx: Tx, auth: AuthContext, roomId: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ userId: roomMember.userId })
    .from(roomMember)
    .where(
      and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.roomId, roomId), eq(roomMember.status, "active")),
    )
    .orderBy(asc(roomMember.createdAt), asc(roomMember.id))
    .limit(1);
  return row?.userId;
}

/**
 * Moves the person's last seen seq up to `seq`, never down and never past the Room's last seq: two tabs at different
 * places leave the furthest one (#17). Nothing happens for someone who is not an active member.
 */
export async function advanceLastReadSeq(db: Db, auth: AuthContext, roomId: string, seq: number): Promise<void> {
  await db
    .update(roomMember)
    .set({
      lastReadSeq: sql`greatest(${roomMember.lastReadSeq}, least(${seq}::bigint, (
        select ${room.lastSeq} from ${room} where ${room.id} = ${roomId} and ${room.workspaceId} = ${auth.workspaceId}
      )))`,
    })
    .where(activeMember(auth, roomId, auth.userId));
}

/**
 * The active membership in the Room of each of `userIds` who has one; the others are not in the map. Under the Room's
 * lock, nobody joins or leaves meanwhile.
 */
export async function findActiveMemberships(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userIds: string[],
): Promise<Map<string, { role: RoomRole; status: "active" }>> {
  if (userIds.length === 0) return new Map();
  const rows = await tx
    .select({ userId: roomMember.userId, role: roomMember.role })
    .from(roomMember)
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.roomId, roomId),
        eq(roomMember.status, "active"),
        inArray(roomMember.userId, userIds),
      ),
    );
  return new Map(rows.map((row) => [row.userId, { role: asRole(row.role), status: "active" }]));
}

const activeRoomAgent = (auth: AuthContext, roomId: string) =>
  and(inWorkspace(roomAgent.workspaceId, auth), eq(roomAgent.roomId, roomId), eq(roomAgent.status, "active"));

/** The agents in the Room, in the order they were added. A removed one is a past record (ADR-0024). */
export async function listRoomAgentIds(db: Db | Tx, auth: AuthContext, roomId: string): Promise<string[]> {
  const rows = await db
    .select({ agentId: roomAgent.agentId })
    .from(roomAgent)
    .where(activeRoomAgent(auth, roomId))
    .orderBy(asc(roomAgent.createdAt), asc(roomAgent.id));
  return rows.map((row) => row.agentId);
}

/** ADR-0082: suspended agents remain present for the Knowledge panel, while workers use only active agents. */
export async function listPresentRoomAgents(db: Db | Tx, auth: AuthContext, roomId: string) {
  return db
    .select({ agentId: roomAgent.agentId, suspended: sql<boolean>`${roomAgent.status} = 'suspended'` })
    .from(roomAgent)
    .where(
      and(
        inWorkspace(roomAgent.workspaceId, auth),
        eq(roomAgent.roomId, roomId),
        inArray(roomAgent.status, ["active", "suspended"]),
      ),
    )
    .orderBy(asc(roomAgent.createdAt), asc(roomAgent.id));
}

export async function insertRoomAgent(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; agentId: string; createdAt: Date },
): Promise<void> {
  await tx
    .insert(roomAgent)
    .values({ ...values, workspaceId: auth.workspaceId, addedBy: auth.userId, status: "active" });
}

/** #757: the agent's row in the Room while it is there, active or suspended (ADR-0082). */
const liveRoomAgent = (auth: AuthContext, roomId: string, agentId: string) =>
  and(
    inWorkspace(roomAgent.workspaceId, auth),
    eq(roomAgent.roomId, roomId),
    eq(roomAgent.agentId, agentId),
    inArray(roomAgent.status, ["active", "suspended"]),
  );

/**
 * Takes the agent out of the Room by marking the row (ADR-0024); `false` when it was not in it. #757: a suspended agent
 * is taken out too.
 */
export async function markRoomAgentRemoved(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
  removedAt: Date,
): Promise<boolean> {
  const rows = await tx
    .update(roomAgent)
    .set({ status: "removed", removedAt, suspendedAt: null })
    .where(liveRoomAgent(auth, roomId, agentId))
    .returning({ id: roomAgent.id });
  return rows.length > 0;
}

/**
 * #757: what the agent's last suspension in the Room said was lacking, by id: the Collections and the people. Read
 * under the Room's lock, so an agent still suspended for the same lack is not suspended again.
 */
export async function findLastAgentSuspension(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<{ collectionIds: string[]; userIds: string[] } | undefined> {
  const [row] = await tx
    .select({
      collectionIds: sql<string[]>`jsonb_path_query_array(${roomEvent.payload}, '$.collections[*].collectionId')`,
      userIds: sql<string[]>`${roomEvent.payload}->'userIds'`,
    })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "agent.suspended"),
        sql`${roomEvent.payload}->>'agentId' = ${agentId}`,
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(1);
  return row;
}

/** #757: whether the agent is in the Room, and how: `active`, `suspended`, or `undefined` when it is not. */
export async function findRoomAgentStatus(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<"active" | "suspended" | undefined> {
  const [row] = await db
    .select({ status: roomAgent.status })
    .from(roomAgent)
    .where(liveRoomAgent(auth, roomId, agentId));
  return row?.status === "suspended" ? "suspended" : row?.status === "active" ? "active" : undefined;
}

/** #757 (ADR-0082): the agents suspended in the Room, the oldest place first. */
export async function listSuspendedRoomAgentIds(db: Db | Tx, auth: AuthContext, roomId: string): Promise<string[]> {
  const rows = await db
    .select({ agentId: roomAgent.agentId })
    .from(roomAgent)
    .where(
      and(inWorkspace(roomAgent.workspaceId, auth), eq(roomAgent.roomId, roomId), eq(roomAgent.status, "suspended")),
    )
    .orderBy(asc(roomAgent.createdAt), asc(roomAgent.id));
  return rows.map((row) => row.agentId);
}

/** #757 (ADR-0082): the agent's place in the Room changes, suspended or back; the caller holds the Room's row. */
export async function setRoomAgentSuspended(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; agentId: string; suspendedAt: Date | null },
): Promise<void> {
  await tx
    .update(roomAgent)
    .set({ status: input.suspendedAt === null ? "active" : "suspended", suspendedAt: input.suspendedAt })
    .where(liveRoomAgent(auth, input.roomId, input.agentId));
}

/**
 * #757 (ADR-0082): the Rooms the agent is in, active or suspended, their rows held `FOR UPDATE` in the order of their
 * ids (ADR-0026): what a change of its knowledge writes in each. The caller holds the agent's row, so no Room takes the
 * agent in meanwhile.
 */
export async function lockRoomsOfAgent(tx: Tx, auth: AuthContext, agentId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: room.id })
    .from(room)
    .innerJoin(roomAgent, and(eq(roomAgent.workspaceId, room.workspaceId), eq(roomAgent.roomId, room.id)))
    .where(
      and(
        inWorkspace(room.workspaceId, auth),
        eq(roomAgent.agentId, agentId),
        inArray(roomAgent.status, ["active", "suspended"]),
      ),
    )
    .orderBy(asc(room.id))
    // The agent's rows in those Rooms too, which the change writes, in the same order as the Rooms'.
    .for("update");
  return rows.map((row) => row.id);
}

/**
 * The Rooms the agent is in, each with whether the caller is an active member of it: the archive confirmation names
 * the ones the caller sees and only counts the others (#16, #17).
 */
export async function listRoomsOfAgent(
  db: Db | Tx,
  auth: AuthContext,
  agentId: string,
): Promise<Array<RoomView & { visible: boolean; suspended: boolean }>> {
  return db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      visible: sql<boolean>`${roomMember.id} is not null`,
      // #757: a Room where the agent is suspended is still one of its Rooms.
      suspended: sql<boolean>`${roomAgent.status} = 'suspended'`,
    })
    .from(roomAgent)
    .innerJoin(room, and(eq(room.id, roomAgent.roomId), eq(room.workspaceId, roomAgent.workspaceId)))
    .leftJoin(
      roomMember,
      and(
        eq(roomMember.roomId, roomAgent.roomId),
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
      ),
    )
    .where(
      and(
        inWorkspace(roomAgent.workspaceId, auth),
        eq(roomAgent.agentId, agentId),
        inArray(roomAgent.status, ["active", "suspended"]),
      ),
    )
    .orderBy(asc(sql`lower(${room.name})`), asc(room.id));
}

/**
 * #429: the Rooms of the ids, by name, each saying whether the caller is an active member of it: what a "Used by" may
 * name, the others being only counted (#17).
 */
export async function listRoomsSeenByCaller(
  db: Db | Tx,
  auth: AuthContext,
  roomIds: string[],
): Promise<Array<RoomView & { visible: boolean }>> {
  return db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      visible: sql<boolean>`${roomMember.id} is not null`,
    })
    .from(room)
    .leftJoin(
      roomMember,
      and(
        eq(roomMember.roomId, room.id),
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
      ),
    )
    .where(and(inWorkspace(room.workspaceId, auth), inArray(room.id, roomIds), isSharedRoom))
    .orderBy(asc(sql`lower(${room.name})`), asc(room.id));
}

/**
 * Locks the default Room of the caller's workspace, as `lockRoom` does; its id, or `undefined` for a workspace
 * created before default Rooms existed (#115).
 */
export async function lockDefaultRoom(tx: Tx, auth: AuthContext): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: room.id })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.isDefault, true)))
    .for("update");
  return row?.id;
}

/** #440: whether the Room is archived, read by a run's post and request under the Room's lock. */
export async function isRoomArchived(db: Db | Tx, auth: AuthContext, roomId: string): Promise<boolean> {
  const archived = await db.$count(
    room,
    and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), isNotNull(room.archivedAt)),
  );
  return archived > 0;
}

/** #988 (D6): whether the Room's memory is on; `false` also for a Room the workspace does not have. */
export async function isRoomMemoryEnabled(db: Db | Tx, auth: AuthContext, roomId: string): Promise<boolean> {
  const enabled = await db.$count(
    room,
    and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), eq(room.memoryEnabled, true)),
  );
  return enabled > 0;
}

/** #988 (D6): turns the Room's memory on or off. */
export async function setRoomMemoryEnabled(tx: Tx, auth: AuthContext, roomId: string, enabled: boolean) {
  await tx
    .update(room)
    .set({ memoryEnabled: enabled })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)));
}

/** #1328: how the Room's agents take a turn uncalled (ADR-0117). */
export type TurnTaking = "natural" | "called_only";

/**
 * #1328: what the turn of the Room's agents reads of the Room: its kind, whether it is archived, and its turn-taking;
 * none for a Room the workspace does not have.
 */
export async function findRoomTurnFacts(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
): Promise<{ kind: string; archived: boolean; turnTaking: TurnTaking } | undefined> {
  const [row] = await db
    .select({ kind: room.kind, archivedAt: room.archivedAt, turnTaking: room.turnTaking })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)));
  if (row === undefined) return undefined;
  return {
    kind: row.kind,
    archived: row.archivedAt !== null,
    turnTaking: row.turnTaking === "called_only" ? "called_only" : "natural",
  };
}

/** #1328: sets how the Room's agents take a turn uncalled. */
export async function setRoomTurnTaking(tx: Tx, auth: AuthContext, roomId: string, turnTaking: TurnTaking) {
  await tx
    .update(room)
    .set({ turnTaking })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)));
}

/**
 * #1411 (ADR-0171): what the welcome of a team Room reads of it: its kind, whether it is archived, its team template,
 * its lead agent and whether it welcomes new members; none for a Room the workspace does not have.
 */
export async function findRoomWelcomeFacts(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
): Promise<
  | {
      kind: string;
      archived: boolean;
      teamTemplate: string | null;
      leadAgentId: string | null;
      welcomeNewMembers: boolean;
      createdBy: string;
    }
  | undefined
> {
  const [row] = await db
    .select({
      createdBy: room.createdBy,
      kind: room.kind,
      archivedAt: room.archivedAt,
      teamTemplate: room.teamTemplate,
      leadAgentId: room.leadAgentId,
      welcomeNewMembers: room.welcomeNewMembers,
    })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)));
  if (row === undefined) return undefined;
  const { archivedAt, ...rest } = row;
  return { ...rest, archived: archivedAt !== null };
}

/**
 * #1411 (ADR-0171): the seq of the agent's latest entry into the Room (`agent.added`), the trigger of the welcome of
 * whoever created a team Room; none when it never entered.
 */
export async function findLastAgentEntrySeq(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
  agentId: string,
): Promise<number | undefined> {
  const [row] = await db
    .select({ seq: roomEvent.seq })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "agent.added"),
        sql`${roomEvent.payload}->>'agentId' = ${agentId}`,
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(1);
  return row?.seq;
}

/** #1411 (ADR-0171): switches whether the team Room's lead welcomes new members. */
export async function setRoomWelcome(tx: Tx, auth: AuthContext, roomId: string, welcomeNewMembers: boolean) {
  await tx
    .update(room)
    .set({ welcomeNewMembers })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)));
}

/** `SELECT ... FOR UPDATE` on the Room row (ADR-0010): appendEvent holds it until the commit. */
export async function lockRoom(tx: Tx, auth: WorkspaceScope, roomId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: room.id })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .for("update");
  return rows.length > 0;
}

/** Gives the Room a new name; `false` when it already had that name, and nothing changed. */
export async function updateRoomName(tx: Tx, auth: AuthContext, roomId: string, name: string): Promise<boolean> {
  const rows = await tx
    .update(room)
    .set({ name })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), ne(room.name, name)))
    .returning({ id: room.id });
  return rows.length > 0;
}

/**
 * #439: archives the Room, or restores it with `archivedAt` null; whether it changed. Only a Room in the other state
 * changes, so a second archive or restore writes nothing.
 */
export async function setRoomArchived(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  archivedAt: Date | null,
): Promise<boolean> {
  const rows = await tx
    .update(room)
    .set({ archivedAt })
    .where(
      and(
        inWorkspace(room.workspaceId, auth),
        eq(room.id, roomId),
        archivedAt === null ? isNotNull(room.archivedAt) : isNull(room.archivedAt),
      ),
    )
    .returning({ id: room.id });
  return rows.length > 0;
}

/** Increments the Room's counter and returns the new value: the seq of the event about to be inserted. */
export async function incrementLastSeq(tx: Tx, auth: WorkspaceScope, roomId: string): Promise<number> {
  const [row] = await tx
    .update(room)
    .set({ lastSeq: sql`${room.lastSeq} + 1` })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .returning({ lastSeq: room.lastSeq });
  if (!row) throw new Error("incrementLastSeq: the locked Room row was not found");
  return row.lastSeq;
}

/**
 * #301: adds one to the version of the Room's permissions and returns the new value. Only the writers of
 * `collection.added` and `collection.removed` call it, in the `change` of `appendEvent`, under the Room's lock.
 */
export async function incrementPermissionsVersion(tx: Tx, auth: AuthContext, roomId: string): Promise<number> {
  const [row] = await tx
    .update(room)
    .set({ permissionsVersion: sql`${room.permissionsVersion} + 1` })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .returning({ permissionsVersion: room.permissionsVersion });
  if (!row) throw new Error("incrementPermissionsVersion: the locked Room row was not found");
  return row.permissionsVersion;
}

/**
 * #305: the current version of the Room's permissions; undefined when the Room is not in the workspace. Under the
 * Room's lock it is the version no other change can move until the transaction ends (G5); without it, what the
 * Postgres has now (G0, ADR-0053: no cache).
 */
export async function findPermissionsVersion(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
): Promise<number | undefined> {
  const [row] = await db
    .select({ permissionsVersion: room.permissionsVersion })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .limit(1);
  return row?.permissionsVersion;
}

/**
 * #1414 (ADR-0174): of the events at `triggers` (a Room and a seq each, as a Run's trigger), the messages a person wrote
 * themselves: not an agent's, not an event of the Room (a person joining, which an agent's greeting answers), and not a
 * Routine's firing (a message marked with `payload.routine`).
 * Answers them as `<roomId>:<seq>`.
 */
export async function findTriggersByPeople(
  db: Db | Tx,
  scope: WorkspaceScope,
  triggers: Array<{ roomId: string; seq: number }>,
): Promise<Set<string>> {
  if (triggers.length === 0) return new Set();
  const rows = await db
    .select({ roomId: roomEvent.roomId, seq: roomEvent.seq })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, scope),
        inArray(roomEvent.roomId, [...new Set(triggers.map((trigger) => trigger.roomId))]),
        inArray(roomEvent.seq, [...new Set(triggers.map((trigger) => trigger.seq))]),
        eq(roomEvent.type, "message.posted"),
        eq(roomEvent.authorType, "user"),
        sql`${roomEvent.payload} -> 'routine' is null`,
      ),
    );
  const asked = new Set(triggers.map((trigger) => `${trigger.roomId}:${trigger.seq}`));
  return new Set(rows.map((row) => `${row.roomId}:${row.seq}`).filter((key) => asked.has(key)));
}

export async function findLastSeq(db: Db | Tx, auth: AuthContext, roomId: string): Promise<number> {
  const [row] = await db
    .select({ lastSeq: room.lastSeq })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)));
  if (!row) throw new Error("findLastSeq: the Room was not found");
  return row.lastSeq;
}

const eventColumns = {
  seq: roomEvent.seq,
  eventId: roomEvent.eventId,
  type: roomEvent.type,
  authorType: roomEvent.authorType,
  authorId: roomEvent.authorId,
  payload: roomEvent.payload,
  createdAt: roomEvent.createdAt,
};

type EventRow = {
  seq: number;
  eventId: string;
  type: string;
  authorType: string;
  authorId: string | null;
  payload: unknown;
  createdAt: Date;
};

function authorOf(row: EventRow): RoomEventAuthor {
  if ((row.authorType === "user" || row.authorType === "agent") && row.authorId) {
    return { type: row.authorType, id: row.authorId };
  }
  if (row.authorType === "system") return { type: "system" };
  throw new Error(`room_event has an author this code does not read: ${row.authorType}`);
}

const MEMBER_CHANGES: ReadonlySet<string> = new Set<MemberChangeType>([
  "member.added",
  "member.removed",
  "member.promoted",
  "member.demoted",
]);
const isMemberChange = (type: string): type is MemberChangeType => MEMBER_CHANGES.has(type);
const MEMBER_ACCESS_CHANGES: ReadonlySet<string> = new Set<MemberAccessChangeType>([
  "member.suspended",
  "member.reinstated",
]);
const isMemberAccessChange = (type: string): type is MemberAccessChangeType => MEMBER_ACCESS_CHANGES.has(type);

function collectionNamesOf(value: unknown[]): Array<{ collectionId: string; name: string }> {
  return value.map((item) => {
    const fieldOf = (name: string): unknown =>
      typeof item === "object" && item !== null ? Object.getOwnPropertyDescriptor(item, name)?.value : undefined;
    const collectionId = fieldOf("collectionId");
    const name = fieldOf("name");
    if (typeof collectionId !== "string" || typeof name !== "string") {
      throw new Error("A Collection of a member's access change has no id or name");
    }
    return { collectionId, name };
  });
}
// #757: and an agent suspended in the Room or back, which name the agent as these do.
const AGENT_CHANGES: ReadonlySet<string> = new Set<AgentChangeType | "agent.suspended" | "agent.reinstated">([
  "agent.added",
  "agent.removed",
  "agent.suspended",
  "agent.reinstated",
]);
const isAgentChange = (type: string): type is AgentChangeType | "agent.suspended" | "agent.reinstated" =>
  AGENT_CHANGES.has(type);
const COLLECTION_CHANGES: ReadonlySet<string> = new Set<CollectionChangeType>([
  "collection.added",
  "collection.removed",
]);
const isCollectionChange = (type: string): type is CollectionChangeType => COLLECTION_CHANGES.has(type);

const isMentionType = (value: unknown): value is Mention["type"] => value === "agent" || value === "user";

/** The mentions of a stored message; one without them, as every one before #17, has only its text. */
function mentionsOf(value: unknown): Mention[] {
  if (!Array.isArray(value)) throw new Error("A message.posted event has mentions that are not a list");
  return value.map((item: { type?: unknown; id?: unknown }) => {
    if (!isMentionType(item.type) || typeof item.id !== "string") throw new Error("A mention has no type or id");
    return { type: item.type, id: item.id };
  });
}

function mentionSpansOf(value: unknown): MentionSpan[] {
  if (!Array.isArray(value)) throw new Error("A message.posted event has mention spans that are not a list");
  return value.map((item: { type?: unknown; id?: unknown; start?: unknown; end?: unknown }) => {
    if (
      !isMentionType(item.type) ||
      typeof item.id !== "string" ||
      typeof item.start !== "number" ||
      typeof item.end !== "number"
    ) {
      throw new Error("A mention span is incomplete");
    }
    return { type: item.type, id: item.id, start: item.start, end: item.end };
  });
}

const SOURCE_KINDS: ReadonlySet<unknown> = new Set<MessageCitation["sourceKind"]>(["notion", "google_drive", "file"]);
const isSourceKind = (value: unknown): value is Exclude<MessageCitation["sourceKind"], "room_memory"> =>
  SOURCE_KINDS.has(value);
const stringOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

/** The citations of a stored reply (#250), field by field: the log is read as written, whatever wrote it. */
function citationsOf(value: unknown): MessageCitation[] {
  if (!Array.isArray(value)) throw new Error("A message.posted event has citations that are not a list");
  return value.map((item: Record<string, unknown>) => {
    if (item.sourceKind === "room_memory") {
      const parsed = StoredMemoryCitation.parse(item);
      return parsed;
    }
    const { number, sourceKind, title, sourceUrl, fileId, snippet, documentId, dataSourceId } = item;
    if (
      typeof number !== "number" ||
      !isSourceKind(sourceKind) ||
      typeof title !== "string" ||
      !stringOrNull(sourceUrl) ||
      !stringOrNull(fileId) ||
      typeof snippet !== "string" ||
      typeof documentId !== "string" ||
      typeof dataSourceId !== "string"
    ) {
      throw new Error("A citation is incomplete");
    }
    return { number, sourceKind, title, sourceUrl, fileId, snippet, documentId, dataSourceId };
  });
}

const isRunStatus = (status: unknown): status is RunStatus =>
  status === "queued" ||
  status === "working" ||
  status === "awaiting_approval" ||
  status === "done" ||
  status === "limit_reached" ||
  status === "failed" ||
  status === "cancelled";

const isText = (value: unknown): value is string => typeof value === "string";
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** #848: the configuration a `creation.proposed` keeps; its format only grows, as any event's. */
function isProposedItem(value: unknown): value is ProposedItem {
  if (!isRecord(value) || value.kind !== "skill") return false;
  const { name, description, whenToUse, instructions, tools } = value;
  return (
    [name, description, whenToUse, instructions].every(isText) &&
    Array.isArray(tools) &&
    tools.every((tool: unknown) => isRecord(tool) && isText(tool.id) && isText(tool.name))
  );
}

const isCreatedItem = (value: unknown): value is { kind: "skill"; id: string; name: string } =>
  isRecord(value) && value.kind === "skill" && isText(value.id) && isText(value.name);

export function toRoomEvent(row: EventRow): RoomEvent {
  const base = { seq: row.seq, eventId: row.eventId, author: authorOf(row), createdAt: row.createdAt };
  const { payload } = row;
  const field = (name: string): unknown =>
    typeof payload === "object" && payload !== null ? Object.getOwnPropertyDescriptor(payload, name)?.value : undefined;
  if (row.type === "reaction.changed") {
    const messageSeq = ChangeReactionBody.shape.messageSeq.safeParse(field("messageSeq"));
    const emoji = (row.authorType === "agent" ? AgentReactionEmoji : ReactionEmoji.nullable()).safeParse(
      field("emoji"),
    );
    if (!messageSeq.success || !emoji.success || (row.authorType !== "user" && row.authorType !== "agent"))
      throw new Error("Invalid stored reaction");
    return { ...base, type: "reaction.changed", payload: { messageSeq: messageSeq.data, emoji: emoji.data } };
  }
  if (row.type === "message.posted") {
    const text = field("text");
    if (typeof text !== "string") throw new Error("A message.posted event has no text");
    const replyToSeq = field("replyToSeq");
    if (replyToSeq !== undefined) {
      if (typeof replyToSeq !== "number") throw new Error("A message.posted event has a replyToSeq that is no seq");
      // #435: a reply written before the version travelled with it has none.
      const agentVersion = field("agentVersion");
      if (agentVersion !== undefined && typeof agentVersion !== "number") {
        throw new Error("A message.posted event has an agentVersion that is no number");
      }
      const reply = { text, replyToSeq, ...(agentVersion !== undefined && { agentVersion }) };
      // #250: only a reply that cites a source has them.
      const citations = field("citations");
      if (citations === undefined) return { ...base, type: "message.posted", payload: reply };
      return { ...base, type: "message.posted", payload: { ...reply, citations: citationsOf(citations) } };
    }
    const mentions = field("mentions");
    // #709: only a message sent with files has them, with its mentions when it has them.
    const attachments = field("attachments");
    if (attachments !== undefined) {
      // A payload off this shape is a broken log: the parse throws.
      const payload = { text, attachments: StoredAttachmentRefs.parse(attachments) };
      if (mentions === undefined) return { ...base, type: "message.posted", payload };
      const mentionSpans = mentionSpansOf(field("mentionSpans"));
      return { ...base, type: "message.posted", payload: { ...payload, mentions: mentionsOf(mentions), mentionSpans } };
    }
    // ADR-0123: a Routine's request carries the Routine's id and name; any other message has none.
    const stored = field("routine");
    const routine =
      isRecord(stored) && isText(stored.id) && isText(stored.name)
        ? { routine: { id: stored.id, name: stored.name } }
        : undefined;
    if (mentions === undefined) return { ...base, type: "message.posted", payload: { text, ...routine } };
    return {
      ...base,
      type: "message.posted",
      payload: {
        text,
        mentions: mentionsOf(mentions),
        mentionSpans: mentionSpansOf(field("mentionSpans")),
        ...routine,
      },
    };
  }
  if (isAgentChange(row.type)) {
    const agentId = field("agentId");
    const name = field("name");
    if (typeof agentId !== "string" || typeof name !== "string") throw new Error(`A ${row.type} event has no agent`);
    if (row.type !== "agent.suspended") return { ...base, type: row.type, payload: { agentId, name } };
    // #757: who lacks what, as the suspension recorded them; a payload off this shape is a broken log, and throws.
    const collections = collectionNamesOf([field("collections")].flat());
    const userIds = [field("userIds")].flat().map(String);
    return { ...base, type: row.type, payload: { agentId, name, collections, userIds } };
  }
  if (isCollectionChange(row.type)) {
    const collectionId = field("collectionId");
    const name = field("name");
    if (typeof collectionId !== "string" || typeof name !== "string") {
      throw new Error(`A ${row.type} event has no Collection`);
    }
    const permissionsVersion = field("permissionsVersion");
    // #754: an agent brought it in or took it out; an admin's link has no agent.
    const agentId = field("agentId");
    // #758: the system's removal of an admin's link when the knowledge moved to the agents.
    const reason = field("reason");
    return {
      ...base,
      type: row.type,
      payload: {
        collectionId,
        name,
        ...(typeof permissionsVersion === "number" && { permissionsVersion }),
        ...(typeof agentId === "string" && { agentId }),
        ...(reason === "knowledge_moved_to_agents" && { reason }),
      },
    };
  }
  if (isMemberAccessChange(row.type)) {
    const userId = field("userId");
    const name = field("name");
    const collections = field("collections");
    if (typeof userId !== "string" || typeof name !== "string" || !Array.isArray(collections)) {
      throw new Error(`A ${row.type} event has no person or no Collections`);
    }
    return { ...base, type: row.type, payload: { userId, name, collections: collectionNamesOf(collections) } };
  }
  if (isMemberChange(row.type)) {
    const userId = field("userId");
    const name = field("name");
    if (typeof userId !== "string" || typeof name !== "string") throw new Error(`A ${row.type} event has no person`);
    return { ...base, type: row.type, payload: { userId, name } };
  }
  // #439: who archived or restored is the author. #440: an archive says what it cancelled; one of #439 says nothing.
  if (row.type === "room.restored") return { ...base, type: row.type, payload: {} };
  if (row.type === "room.archived") {
    const cancelled = field("cancelled");
    if (cancelled === undefined) return { ...base, type: row.type, payload: {} };
    // Only `archiveRoom` writes it, with both counts; anything else reads as no number, which the API refuses.
    const runs = Number(Reflect.get(Object(cancelled), "runs"));
    const approvals = Number(Reflect.get(Object(cancelled), "approvals"));
    return { ...base, type: row.type, payload: { cancelled: { runs, approvals } } };
  }
  if (row.type === "room.renamed") {
    const name = field("name");
    if (typeof name !== "string") throw new Error("A room.renamed event has no name");
    return { ...base, type: "room.renamed", payload: { name } };
  }
  if (row.type === "run.state_changed") {
    const runId = field("runId");
    const agentId = field("agentId");
    const status = field("status");
    const triggerSeq = field("triggerSeq");
    if (
      typeof runId !== "string" ||
      typeof agentId !== "string" ||
      !isRunStatus(status) ||
      typeof triggerSeq !== "number"
    ) {
      throw new Error("A run.state_changed event has no run");
    }
    const run = { runId, agentId, triggerSeq };
    if (status === "queued") {
      // #233: only a run launched again by "Try again" has it.
      const retryOf = field("retryOf");
      if (retryOf === undefined) return { ...base, type: "run.state_changed", payload: { ...run, status } };
      if (typeof retryOf !== "string") throw new Error("A queued run.state_changed event repeats no run");
      return { ...base, type: "run.state_changed", payload: { ...run, status, retryOf } };
    }
    if (status !== "limit_reached" && status !== "failed" && status !== "cancelled") {
      return { ...base, type: "run.state_changed", payload: { ...run, status } };
    }
    // #20, #37: a run that stopped, failed or was cancelled says who asked for it.
    const requestedBy = field("requestedBy");
    if (typeof requestedBy !== "string") throw new Error(`A ${status} run.state_changed event has no requester`);
    // ADR-0040: why a run failed is not read, also from the events written before, which still hold it. #1157: only
    // that Agora could not authenticate with the model's provider.
    if (status === "failed") {
      const cause = field("cause") === "provider_auth" ? { cause: "provider_auth" as const } : {};
      return { ...base, type: "run.state_changed", payload: { ...run, status, requestedBy, ...cause } };
    }
    const reason = field("reason");
    if (status === "limit_reached" && isRunLimit(reason)) {
      return { ...base, type: "run.state_changed", payload: { ...run, status, reason, requestedBy } };
    }
    if (status === "cancelled" && isRunCancellation(reason)) {
      return { ...base, type: "run.state_changed", payload: { ...run, status, reason, requestedBy } };
    }
    // #387: a run a person stopped, or removed from the queue, says who.
    const stoppedBy = field("stoppedBy");
    if (status === "cancelled" && reason === "removed_from_queue" && typeof stoppedBy === "string") {
      return { ...base, type: "run.state_changed", payload: { ...run, status, reason, requestedBy, stoppedBy } };
    }
    if (status === "cancelled" && reason === "stopped" && typeof stoppedBy === "string") {
      const actions = stoppedActionsOf(field("actions"));
      return {
        ...base,
        type: "run.state_changed",
        payload: { ...run, status, reason, requestedBy, stoppedBy, actions },
      };
    }
    throw new Error(`A ${status} run.state_changed event has no reason it knows`);
  }
  if (row.type === "run.dismissed") {
    const runId = field("runId");
    const agentId = field("agentId");
    if (typeof runId !== "string" || typeof agentId !== "string") throw new Error("A run.dismissed event has no run");
    return { ...base, type: "run.dismissed", payload: { runId, agentId } };
  }
  if (row.type === "run.messages_read") {
    const runId = field("runId");
    const agentId = field("agentId");
    const messageSeqs = field("messageSeqs");
    if (
      typeof runId !== "string" ||
      typeof agentId !== "string" ||
      !Array.isArray(messageSeqs) ||
      !messageSeqs.every((seq) => typeof seq === "number")
    )
      throw new Error("A run.messages_read event has no run or messages");
    return { ...base, type: "run.messages_read", payload: { runId, agentId, messageSeqs } };
  }
  if (row.type === "approval.requested") {
    const ids = ["approvalId", "runId", "requestedBy", "toolId", "toolName", "operation", "expiresAt"] as const;
    const [approvalId, runId, requestedBy, toolId, toolName, operation, expiresAt] = ids.map(field);
    const args = field("args");
    const accountOwner = field("accountOwner");
    const needsAccount = field("needsAccount");
    const toolServer = field("toolServer");
    const rule = field("rule");
    const byLevel = field("byLevel");
    if (
      typeof approvalId !== "string" ||
      typeof runId !== "string" ||
      typeof requestedBy !== "string" ||
      typeof toolId !== "string" ||
      typeof toolName !== "string" ||
      typeof operation !== "string" ||
      typeof expiresAt !== "string" ||
      typeof args !== "object" ||
      args === null ||
      Array.isArray(args)
    ) {
      throw new Error("An approval.requested event is incomplete");
    }
    return {
      ...base,
      type: "approval.requested",
      payload: {
        approvalId,
        runId,
        requestedBy,
        toolId,
        toolName,
        operation,
        args: { ...args },
        expiresAt,
        // #693: only in the requests of a write with a person's own account, written since.
        ...(typeof accountOwner === "string" ? { accountOwner } : {}),
        ...(needsAccount === true ? { needsAccount: true as const } : {}),
        ...(typeof toolServer === "string" ? { toolServer } : {}),
        ...(isRuleRef(rule) ? { rule: { ruleId: rule.ruleId, createdBy: rule.createdBy } } : {}),
        // ADR-0168: only in the requests a "Read and write" level ran, written since.
        ...(typeof byLevel === "object" &&
        byLevel !== null &&
        "grantedBy" in byLevel &&
        typeof byLevel.grantedBy === "string"
          ? { byLevel: { grantedBy: byLevel.grantedBy } }
          : {}),
      },
    };
  }
  if (row.type === "approval.approved" || row.type === "approval.declined" || row.type === "approval.expired") {
    const approvalId = field("approvalId");
    const runId = field("runId");
    if (typeof approvalId !== "string" || typeof runId !== "string")
      throw new Error(`A ${row.type} event has no approval`);
    if (row.type === "approval.approved") {
      const rule = field("rule");
      const made =
        typeof rule === "object" && rule !== null && "ruleId" in rule && "scope" in rule
          ? { ruleId: String(rule.ruleId), scope: rule.scope === "room" ? ("room" as const) : ("everywhere" as const) }
          : undefined;
      return { ...base, type: row.type, payload: { approvalId, runId, ...(made ? { rule: made } : {}) } };
    }
    if (row.type === "approval.declined") {
      const reason = field("reason");
      return {
        ...base,
        type: row.type,
        payload: { approvalId, runId, ...(typeof reason === "string" ? { reason } : {}) },
      };
    }
    return { ...base, type: row.type, payload: { approvalId, runId } };
  }
  if (row.type === "approval.cancelled") {
    const approvalId = field("approvalId");
    const runId = field("runId");
    const stoppedBy = field("stoppedBy");
    if (typeof approvalId !== "string" || typeof runId !== "string" || typeof stoppedBy !== "string") {
      throw new Error("An approval.cancelled event is incomplete");
    }
    return { ...base, type: "approval.cancelled", payload: { approvalId, runId, stoppedBy } };
  }
  if (
    row.type === "tool_request.created" ||
    row.type === "tool_request.accepted" ||
    row.type === "tool_request.declined"
  ) {
    return { ...base, type: row.type, payload: {} };
  }
  if (row.type === "creation.proposed") {
    const proposalId = field("proposalId");
    const proposal = field("proposal");
    if (typeof proposalId !== "string" || !isProposedItem(proposal)) throw new Error("A proposal event is incomplete");
    return { ...base, type: "creation.proposed", payload: { proposalId, proposal } };
  }
  if (row.type === "creation.completed" || row.type === "creation.declined") {
    const proposalId = field("proposalId");
    const decidedBy = field("decidedBy");
    if (typeof proposalId !== "string" || typeof decidedBy !== "string") {
      throw new Error(`A ${row.type} event has no proposal`);
    }
    if (row.type === "creation.declined") return { ...base, type: row.type, payload: { proposalId, decidedBy } };
    const item = field("item");
    if (!isCreatedItem(item)) throw new Error("A creation.completed event has no item");
    return { ...base, type: row.type, payload: { proposalId, decidedBy, item } };
  }
  if (row.type === "action.finished") {
    const approvalId = field("approvalId");
    const runId = field("runId");
    const status = field("status");
    const called = field("toolCalled");
    if (
      typeof approvalId !== "string" ||
      typeof runId !== "string" ||
      (status !== "executed" && status !== "failed" && status !== "interrupted" && status !== "not_allowed")
    ) {
      throw new Error("An action.finished event is incomplete");
    }
    // #493: absent when not known, and before #493.
    const toolCalled = called === true ? true : called === false ? false : undefined;
    return { ...base, type: "action.finished", payload: { approvalId, runId, status, toolCalled } };
  }
  if (
    row.type === "memory.confirmed" ||
    row.type === "memory.admitted" ||
    row.type === "memory.contested" ||
    row.type === "memory.conflicted" ||
    row.type === "memory.superseded" ||
    row.type === "memory.retracted" ||
    row.type === "memory.erased"
  ) {
    const memoryId = field("memoryId");
    const kind = MemoryKind.safeParse(field("kind"));
    if (typeof memoryId !== "string" || !kind.success) throw new Error(`A ${row.type} event has no memory item`);
    if (row.type !== "memory.confirmed" && row.type !== "memory.admitted")
      return { ...base, type: row.type, payload: { memoryId, kind: kind.data } };
    const sourceSeqs = [field("sourceSeqs")].flat().map(Number);
    const supersedesId = field("supersedesId");
    return {
      ...base,
      type: row.type,
      payload: {
        memoryId,
        kind: kind.data,
        sourceSeqs,
        ...(typeof supersedesId === "string" && { supersedesId }),
      },
    };
  }
  // #1043: a call of the Room; #1214 (ADR-0138): a `call.started` written before it has no platform, and was Meet.
  if (
    row.type === "call.started" ||
    row.type === "call.utterance" ||
    row.type === "call.ended" ||
    row.type === "call.transcription_paused" ||
    row.type === "call.nothing_to_summarize" ||
    row.type === "call.out_of_credits" ||
    row.type === "call.agents_idle"
  ) {
    const callId = field("callId");
    if (typeof callId !== "string") throw new Error(`A ${row.type} event has no call`);
    if (
      row.type === "call.transcription_paused" ||
      row.type === "call.nothing_to_summarize" ||
      row.type === "call.out_of_credits"
    )
      return { ...base, type: row.type, payload: { callId } };
    if (row.type === "call.agents_idle") {
      const idleMinutes = field("idleMinutes");
      if (typeof idleMinutes !== "number") throw new Error("A call.agents_idle event has no idle minutes");
      return { ...base, type: row.type, payload: { callId, idleMinutes } };
    }
    if (row.type === "call.ended") {
      const reason = CallEndReason.safeParse(field("reason"));
      return { ...base, type: row.type, payload: { callId, ...(reason.success && { reason: reason.data }) } };
    }
    if (row.type === "call.started") {
      const agentIds = [field("agentIds")].flat().filter((id): id is string => typeof id === "string");
      const written = field("platform");
      const platform = CallPlatform.options.find((one) => one === written) ?? "google_meet";
      return { ...base, type: row.type, payload: { callId, agentIds, platform } };
    }
    const speaker = field("speaker");
    const text = field("text");
    const name = speaker !== null && typeof speaker === "object" && "name" in speaker ? speaker.name : undefined;
    const userId = speaker !== null && typeof speaker === "object" && "userId" in speaker ? speaker.userId : undefined;
    if (typeof name !== "string" || typeof text !== "string") throw new Error("A call.utterance event is incomplete");
    return {
      ...base,
      type: row.type,
      payload: {
        callId,
        speaker: { name, ...(typeof userId === "string" && { userId }) },
        text,
        durationMs: Number(field("durationMs") ?? 0),
      },
    };
  }
  // The other types of the check constraint have no writer yet; each arrives with the issue that writes it.
  throw new Error(`room_event has a type this code does not read yet: ${row.type}`);
}

/** #387: the actions of a stopped run's event, as it wrote them. */
function stoppedActionsOf(actions: unknown): StoppedAction[] {
  if (!Array.isArray(actions)) throw new Error("A stopped run.state_changed event has no list of actions");
  return actions.map((action: unknown) => {
    const field = (name: string): unknown =>
      typeof action === "object" && action !== null ? Reflect.get(action, name) : undefined;
    const [approvalId, toolName, operation] = ["approvalId", "toolName", "operation"].map(field);
    if (typeof approvalId !== "string" || typeof toolName !== "string" || typeof operation !== "string") {
      throw new Error("A stopped run.state_changed event has an incomplete action");
    }
    return { approvalId, toolName, operation };
  });
}

export async function findEventByEventId(
  tx: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
  eventId: string,
): Promise<RoomEvent | undefined> {
  const [row] = await tx
    .select(eventColumns)
    .from(roomEvent)
    .where(and(inWorkspace(roomEvent.workspaceId, auth), eq(roomEvent.roomId, roomId), eq(roomEvent.eventId, eventId)));
  return row ? toRoomEvent(row) : undefined;
}

/** #250: the event at `seq` of the Room, read without deciding who may see it; the caller decides first. */
export async function findEventBySeq(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
  seq: number,
): Promise<RoomEvent | undefined> {
  const [row] = await db
    .select(eventColumns)
    .from(roomEvent)
    .where(and(inWorkspace(roomEvent.workspaceId, auth), eq(roomEvent.roomId, roomId), eq(roomEvent.seq, seq)));
  return row ? toRoomEvent(row) : undefined;
}

/** #285: the events of the Room among `seqs`, in one query, by seq; a seq the Room does not have is left out. */
export async function findEventsBySeqs(
  db: Db | Tx,
  auth: WorkspaceScope,
  roomId: string,
  seqs: number[],
): Promise<RoomEvent[]> {
  if (seqs.length === 0) return [];
  const rows = await db
    .select(eventColumns)
    .from(roomEvent)
    .where(and(inWorkspace(roomEvent.workspaceId, auth), eq(roomEvent.roomId, roomId), inArray(roomEvent.seq, seqs)))
    .orderBy(asc(roomEvent.seq));
  return rows.map(toRoomEvent);
}

/** #1043: how many lines each call of the Room has, and the seq of its `call.ended` (null while it goes on). */
export async function countCallEvents(
  db: Db | Tx,
  scope: WorkspaceScope,
  roomId: string,
  callIds: string[],
): Promise<Map<string, { lines: number; endedSeq: number | null }>> {
  if (callIds.length === 0) return new Map();
  const callId = sql<string>`${roomEvent.payload} ->> 'callId'`;
  const rows = await db
    .select({
      callId,
      lines: sql<number>`count(*) filter (where ${roomEvent.type} = 'call.utterance')`.mapWith(Number),
      endedSeq: sql<number | null>`min(${roomEvent.seq}) filter (where ${roomEvent.type} = 'call.ended')`.mapWith(
        (value) => (value === null ? null : Number(value)),
      ),
    })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, scope),
        eq(roomEvent.roomId, roomId),
        inArray(roomEvent.type, ["call.utterance", "call.ended"]),
        inArray(callId, callIds),
      ),
    )
    .groupBy(callId);
  return new Map(rows.map((row) => [row.callId, { lines: row.lines, endedSeq: row.endedSeq }]));
}

/**
 * #1265: where a call of the Room happens, from its `call.started`: the Room's own call or an external meeting's
 * platform. Null when the Room has no such call.
 */
export async function findCallPlatform(
  db: Db | Tx,
  scope: WorkspaceScope,
  roomId: string,
  callId: string,
): Promise<CallPlatform | null> {
  const [row] = await db
    .select(eventColumns)
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, scope),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "call.started"),
        sql`${roomEvent.payload} ->> 'callId' = ${callId}`,
      ),
    )
    .limit(1);
  const started = row ? toRoomEvent(row) : undefined;
  return started?.type === "call.started" ? started.payload.platform : null;
}

/** #1043: the lines spoken in one call of the Room, its `call.utterance` events, by seq. */
export async function listCallUtterances(
  db: Db | Tx,
  scope: WorkspaceScope,
  roomId: string,
  callId: string,
): Promise<Array<Extract<RoomEvent, { type: "call.utterance" }>>> {
  const rows = await db
    .select(eventColumns)
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, scope),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "call.utterance"),
        sql`${roomEvent.payload} ->> 'callId' = ${callId}`,
      ),
    )
    .orderBy(asc(roomEvent.seq));
  return rows.map(toRoomEvent).filter((event) => event.type === "call.utterance");
}

/**
 * #1043: the agents' replies to the events of the Room among `seqs` (`message.posted` by an agent whose `replyToSeq`
 * is one of them), by seq. For a call's `call.ended`, the reply is the summary of the call.
 */
export async function listAgentRepliesTo(
  db: Db | Tx,
  scope: WorkspaceScope,
  roomId: string,
  seqs: number[],
): Promise<Array<{ seq: number; replyToSeq: number; agentId: string; text: string }>> {
  if (seqs.length === 0) return [];
  const rows = await db
    .select(eventColumns)
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, scope),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "message.posted"),
        eq(roomEvent.authorType, "agent"),
        inArray(sql`(${roomEvent.payload} ->> 'replyToSeq')::bigint`, seqs),
      ),
    )
    .orderBy(asc(roomEvent.seq));
  return rows
    .map(toRoomEvent)
    .flatMap((event) =>
      event.type === "message.posted" && event.author.type === "agent" && event.payload.replyToSeq !== undefined
        ? [{ seq: event.seq, replyToSeq: event.payload.replyToSeq, agentId: event.author.id, text: event.payload.text }]
        : [],
    );
}

/**
 * #385: the seq of each event of the Room among `eventIds`, by event id, in one query by the Room's unique index of
 * event ids; an id the Room does not have is left out. Only the seq: the caller reads no content.
 */
export async function findEventSeqs(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  eventIds: string[],
): Promise<Map<string, number>> {
  if (eventIds.length === 0) return new Map();
  const rows = await db
    .select({ eventId: roomEvent.eventId, seq: roomEvent.seq })
    .from(roomEvent)
    .where(
      and(inWorkspace(roomEvent.workspaceId, auth), eq(roomEvent.roomId, roomId), inArray(roomEvent.eventId, eventIds)),
    );
  return new Map(rows.map((row) => [row.eventId, row.seq]));
}

/** Only appendEvent calls it, after locking the Room and taking the seq from its counter (ADR-0010). */
export async function insertEvent(
  tx: Tx,
  auth: WorkspaceScope,
  event: Omit<RoomEvent, "createdAt"> & { id: string; roomId: string; createdAt: Date },
): Promise<RoomEvent> {
  const [row] = await tx
    .insert(roomEvent)
    .values({
      id: event.id,
      workspaceId: auth.workspaceId,
      roomId: event.roomId,
      seq: event.seq,
      eventId: event.eventId,
      type: event.type,
      authorType: event.author.type,
      authorId: event.author.type === "system" ? null : event.author.id,
      payload: event.payload,
      createdAt: event.createdAt,
    })
    .returning(eventColumns);
  if (!row) throw new Error("insert into room_event returned no row");
  return toRoomEvent(row);
}

/**
 * A page of the log, always in ascending seq. With `before`, the `limit` events right before it (scrolling up
 * through the history); otherwise the `limit` events after `after`, or the most recent ones when neither is given.
 */
export async function listEvents(
  db: Db | Tx,
  auth: WorkspaceScope,
  page: { roomId: string; after?: number | undefined; before?: number | undefined; limit: number },
): Promise<RoomEvent[]> {
  const fromTheEnd = page.after === undefined;
  const rows = await db
    .select(eventColumns)
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, page.roomId),
        page.after === undefined ? undefined : gt(roomEvent.seq, page.after),
        page.before === undefined ? undefined : lt(roomEvent.seq, page.before),
      ),
    )
    .orderBy(fromTheEnd ? desc(roomEvent.seq) : asc(roomEvent.seq))
    .limit(page.limit);
  const events = rows.map(toRoomEvent);
  return fromTheEnd ? events.reverse() : events;
}

/**
 * #301 (#3, P9): the Collections unlinked from the Room after an agent answered there while they were linked: a
 * `message.posted` by an agent between a `collection.added` and the next `collection.removed` of the same
 * Collection. Each of them still counts in the Room's entry requirement; one linked and unlinked with no answer in
 * between does not. The Collections linked now are not here: `room_collection` says which they are. #754 (ADR-0082):
 * a Collection an agent brought counts only if that agent answered while it was there; an admin's link, as before,
 * with any agent's answer.
 */
export async function findCollectionsAnsweredWith(db: Db | Tx, auth: AuthContext, roomId: string): Promise<string[]> {
  const ofRoom = and(inWorkspace(roomEvent.workspaceId, auth), eq(roomEvent.roomId, roomId));
  const collectionId = sql<string>`${roomEvent.payload}->>'collectionId'`;
  // `null` for an admin's link, which any agent's answer covers.
  const agentId = sql<string | null>`${roomEvent.payload}->>'agentId'`;
  const changes = db.$with("collection_changes").as(
    db
      .select({
        collectionId: collectionId.as("collection_id"),
        agentId: agentId.as("agent_id"),
        type: roomEvent.type,
        seq: roomEvent.seq,
        nextSeq: sql<
          number | null
        >`lead(${roomEvent.seq}) over (partition by ${collectionId}, ${agentId} order by ${roomEvent.seq})`.as(
          "next_seq",
        ),
      })
      .from(roomEvent)
      .where(and(ofRoom, inArray(roomEvent.type, ["collection.added", "collection.removed"]))),
  );
  const answer = db
    .select({ seq: roomEvent.seq })
    .from(roomEvent)
    .where(
      and(
        ofRoom,
        eq(roomEvent.type, "message.posted"),
        eq(roomEvent.authorType, "agent"),
        gt(roomEvent.seq, changes.seq),
        lt(roomEvent.seq, changes.nextSeq),
        or(isNull(changes.agentId), sql`${roomEvent.authorId}::text = ${changes.agentId}`),
      ),
    );
  const rows = await db
    .with(changes)
    .selectDistinct({ collectionId: changes.collectionId })
    .from(changes)
    .where(and(eq(changes.type, "collection.added"), isNotNull(changes.nextSeq), exists(answer)))
    .orderBy(asc(changes.collectionId));
  return rows.map((row) => row.collectionId);
}

/**
 * A message of the log as a run reads it: who wrote it, when (#315) and its text. #307: and the Room its row belongs
 * to, which the run's context checks (G1).
 */
export type RoomMessage = {
  roomId: string;
  seq: number;
  author: RoomEventAuthor;
  /** #1043: a line spoken in a call, by the name the call showed; the author is then the system. */
  speaker?: string;
  /**
   * #1269: a line spoken in an external meeting (#1255), which the bridge writes with no `user_…`: who said it is not
   * known, whatever name the meeting showed.
   */
  externalSpeaker?: true;
  createdAt: Date;
  text: string;
  /** #709: the files the message went with, by id and name; none for most messages. */
  attachments: Array<{ id: string; name: string; kind: AttachmentKind; sizeBytes: number }>;
};

/** ADR-0097: the seq of the last message a person wrote in the Room past `seq`; none when nobody did. */
export async function findLastPersonMessageSeqAfter(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  seq: number,
): Promise<number | undefined> {
  const [row] = await db
    .select({ seq: roomEvent.seq })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "message.posted"),
        eq(roomEvent.authorType, "user"),
        gt(roomEvent.seq, seq),
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(1);
  return row?.seq;
}

/** #876: the agent's last statement is independent of other authors and the context's size limit. */
export async function findLastAgentMessageText(
  db: Db | Tx,
  auth: AuthContext,
  input: { roomId: string; agentId: string },
): Promise<string | undefined> {
  const [row] = await db
    .select({ text: sql<string>`${roomEvent.payload}->>'text'` })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        eq(roomEvent.type, "message.posted"),
        eq(roomEvent.authorType, "agent"),
        eq(roomEvent.authorId, input.agentId),
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(1);
  return row?.text;
}

/**
 * The messages of the Room with seq up to `upTo`, the newest first, `limit` at a time: what a run reads back from
 * its request until its budget is full (#18). Other events are left out.
 */
export async function listMessagesUpTo(
  db: Db | Tx,
  auth: AuthContext,
  page: { roomId: string; upTo: number; after: number; limit: number },
): Promise<RoomMessage[]> {
  const rows = await db
    .select({ ...eventColumns, roomId: roomEvent.roomId })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, page.roomId),
        inArray(roomEvent.type, CONVERSATION_TYPES),
        lte(roomEvent.seq, page.upTo),
        gt(roomEvent.seq, page.after),
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(page.limit);
  return rows.flatMap((row) => toRoomMessages(row));
}

/**
 * The messages of the Room with seq up to `upTo` that went with files, the newest first, `limit` at most: what a run
 * reads with `read_room_file` (founder's request, 2026-11-13).
 */
export async function listMessagesWithFilesUpTo(
  db: Db | Tx,
  auth: AuthContext,
  input: { roomId: string; upTo: number; limit: number },
): Promise<RoomMessage[]> {
  const rows = await db
    .select({ ...eventColumns, roomId: roomEvent.roomId })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        eq(roomEvent.type, "message.posted"),
        lte(roomEvent.seq, input.upTo),
        sql`jsonb_array_length(coalesce(${roomEvent.payload} -> 'attachments', '[]'::jsonb)) > 0`,
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(input.limit);
  return rows.flatMap((row) => toRoomMessages(row));
}

/**
 * The messages of the Room with seq up to `upTo` that went with a file of `name` (compared trimmed and in lower case),
 * the newest first, `limit` at most: the file `read_room_file` reads, however far back it was sent.
 */
export async function listMessagesWithFileNamedUpTo(
  db: Db | Tx,
  auth: AuthContext,
  input: { roomId: string; upTo: number; name: string; limit: number },
): Promise<RoomMessage[]> {
  const rows = await db
    .select({ ...eventColumns, roomId: roomEvent.roomId })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        eq(roomEvent.type, "message.posted"),
        lte(roomEvent.seq, input.upTo),
        sql`exists (select 1 from jsonb_array_elements(coalesce(${roomEvent.payload} -> 'attachments', '[]'::jsonb)) as file where lower(btrim(file ->> 'name')) = ${input.name.trim().toLowerCase()})`,
      ),
    )
    .orderBy(desc(roomEvent.seq))
    .limit(input.limit);
  return rows.flatMap((row) => toRoomMessages(row));
}

/** #986: who wrote a message in the Room with seq up to `upTo`, once each. */
export async function listMessageAuthorsUpTo(
  db: Db | Tx,
  auth: AuthContext,
  input: { roomId: string; upTo: number },
): Promise<Array<{ type: "user" | "agent"; id: string }>> {
  const rows = await db
    .selectDistinct({ authorType: roomEvent.authorType, authorId: roomEvent.authorId })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        eq(roomEvent.type, "message.posted"),
        lte(roomEvent.seq, input.upTo),
      ),
    );
  return rows.flatMap(({ authorType, authorId }) =>
    (authorType === "user" || authorType === "agent") && authorId !== null ? [{ type: authorType, id: authorId }] : [],
  );
}

/** #986: the messages of the Room with seq from `from` to `to`, in the Room's order, `limit` at most. */
export async function listMessagesBetween(
  db: Db | Tx,
  auth: WorkspaceScope,
  input: { roomId: string; from: number; to: number; limit: number },
): Promise<RoomMessage[]> {
  const rows = await db
    .select({ ...eventColumns, roomId: roomEvent.roomId })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        inArray(roomEvent.type, CONVERSATION_TYPES),
        gte(roomEvent.seq, input.from),
        lte(roomEvent.seq, input.to),
      ),
    )
    .orderBy(asc(roomEvent.seq))
    .limit(input.limit);
  return rows.flatMap((row) => toRoomMessages(row));
}

/**
 * #986 (ADR-0110): the messages of one Room, up to `upTo`, holding a word of `words` or one that starts with it, the
 * most relevant first and the newest on a tie: the Postgres text search, with the `simple` configuration (no stemming,
 * the Room's languages vary). `words` hold only letters and digits, so they cannot change the query's syntax. Optional
 * dates (`from` inclusive, `before` exclusive) and authors narrow it.
 */
export async function searchRoomMessages(
  db: Db | Tx,
  auth: AuthContext,
  input: {
    roomId: string;
    upTo: number;
    words: string[];
    from?: Date | undefined;
    before?: Date | undefined;
    authors?: Array<{ type: "user" | "agent"; id: string }> | undefined;
    limit: number;
  },
): Promise<RoomMessage[]> {
  if (input.words.length === 0 || input.authors?.length === 0) return [];
  const query = sql`to_tsquery('simple', ${input.words.map((word) => `${word}:*`).join(" | ")})`;
  const document = sql`to_tsvector('simple', ${roomEvent.payload} ->> 'text')`;
  const rows = await db
    .select({ ...eventColumns, roomId: roomEvent.roomId })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, input.roomId),
        eq(roomEvent.type, "message.posted"),
        lte(roomEvent.seq, input.upTo),
        input.from === undefined ? undefined : gte(roomEvent.createdAt, input.from),
        input.before === undefined ? undefined : lt(roomEvent.createdAt, input.before),
        input.authors === undefined
          ? undefined
          : or(
              ...input.authors.map((author) =>
                and(eq(roomEvent.authorType, author.type), eq(roomEvent.authorId, author.id)),
              ),
            ),
        sql`${document} @@ ${query}`,
      ),
    )
    .orderBy(sql`ts_rank(${document}, ${query}) desc`, desc(roomEvent.seq))
    .limit(input.limit);
  return rows.flatMap((row) => toRoomMessages(row));
}

/** A message of the log as a run reads it; any other event is left out. */
/** #1043: what a run and the history tools read as the conversation: messages, and the lines spoken in a call. */
const CONVERSATION_TYPES = ["message.posted", "call.utterance"];

function toRoomMessages(row: EventRow & { roomId: string }): RoomMessage[] {
  const event = toRoomEvent(row);
  if (event.type === "call.utterance") {
    return [
      {
        roomId: row.roomId,
        seq: event.seq,
        author: event.author,
        speaker: event.payload.speaker.name,
        ...(event.payload.speaker.userId === undefined && { externalSpeaker: true as const }),
        createdAt: event.createdAt,
        text: event.payload.text,
        attachments: [],
      },
    ];
  }
  return event.type === "message.posted"
    ? [
        {
          roomId: row.roomId,
          seq: event.seq,
          author: event.author,
          createdAt: event.createdAt,
          text: event.payload.text,
          attachments: event.payload.attachments ?? [],
        },
      ]
    : [];
}

/** Every Room of the caller's workspace, the most recent first: "All rooms", only for an Owner (#21). */
export async function listRoomsOfWorkspace(
  db: Db,
  auth: AuthContext,
): Promise<Array<RoomView & { archived: boolean; isDefault: boolean }>> {
  return db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
      archived: sql<boolean>`${room.archivedAt} is not null`,
      isDefault: room.isDefault,
    })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), isSharedRoom))
    .orderBy(desc(room.createdAt), desc(room.id));
}

/** The active members of every Room of the caller's workspace, in the order they joined. */
export async function listMembersOfWorkspaceRooms(
  db: Db,
  auth: AuthContext,
): Promise<Array<{ roomId: string; userId: string; role: RoomRole }>> {
  const rows = await db
    .select({ roomId: roomMember.roomId, userId: roomMember.userId, role: roomMember.role })
    .from(roomMember)
    .where(and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.status, "active")))
    .orderBy(asc(roomMember.createdAt), asc(roomMember.id));
  return rows.map((row) => ({ ...row, role: asRole(row.role) }));
}

/** #651: the query as a pattern of ILIKE that matches its characters only: `%`, `_` and `\\` are escaped. */
const containing = (term: string) => `%${term.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

/** #651: the Rooms the caller is an active member of whose name contains the term, by name. */
export async function searchRoomsOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  term: string,
  limit: number,
): Promise<Array<{ id: string; name: string; archived: boolean; membership: Membership }>> {
  const rows = await db
    .select({
      id: room.id,
      name: room.name,
      archivedAt: room.archivedAt,
      role: roomMember.role,
      status: roomMember.status,
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        isSharedRoom,
        sql`${room.name} ilike ${containing(term)}`,
      ),
    )
    .orderBy(asc(room.name), asc(room.id))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    archived: row.archivedAt !== null,
    membership: { role: asRole(row.role), status: asStatus(row.status) },
  }));
}

/**
 * #651: the messages whose text contains the term, in the Rooms the caller is an active member of, the most recent
 * first. Read through the caller's memberships, so a Room they are not in is never scanned.
 */
export async function searchMessagesOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  term: string,
  limit: number,
): Promise<
  Array<{
    roomId: string;
    roomName: string;
    roomArchived: boolean;
    seq: number;
    author: { type: "user" | "agent"; id: string };
    createdAt: Date;
    text: string;
    membership: Membership;
  }>
> {
  const text = sql<string>`${roomEvent.payload} ->> 'text'`;
  const rows = await db
    .select({
      roomId: roomEvent.roomId,
      roomName: room.name,
      roomArchivedAt: room.archivedAt,
      seq: roomEvent.seq,
      authorType: roomEvent.authorType,
      authorId: roomEvent.authorId,
      createdAt: roomEvent.createdAt,
      text,
      role: roomMember.role,
      status: roomMember.status,
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .innerJoin(
      roomEvent,
      and(eq(roomEvent.roomId, roomMember.roomId), eq(roomEvent.workspaceId, roomMember.workspaceId)),
    )
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        isSharedRoom,
        eq(roomEvent.type, "message.posted"),
        sql`${text} ilike ${containing(term)}`,
      ),
    )
    .orderBy(desc(roomEvent.createdAt), desc(roomEvent.seq))
    .limit(limit);
  return rows.flatMap((row) => {
    // A message is written by a person or an agent; the check constraint keeps the id for both.
    const type = row.authorType === "user" ? "user" : row.authorType === "agent" ? "agent" : null;
    if (type === null || row.authorId === null) return [];
    return [
      {
        roomId: row.roomId,
        roomName: row.roomName,
        roomArchived: row.roomArchivedAt !== null,
        seq: row.seq,
        author: { type, id: row.authorId },
        createdAt: row.createdAt,
        text: row.text,
        membership: { role: asRole(row.role), status: asStatus(row.status) },
      },
    ];
  });
}

/** What a search of messages found: the message, its Room and the caller's membership in it. */
export type FoundMessage = {
  roomId: string;
  roomName: string;
  roomArchived: boolean;
  seq: number;
  author: { type: "user" | "agent"; id: string };
  createdAt: Date;
  text: string;
  membership: Membership;
};

/**
 * ADR-0125: the messages of the Rooms the caller is an active member of that match the full-text search, the most
 * recent first. `words` go to `websearch_to_tsquery('simple', …)`, which takes any text without error; `prefix`, a
 * word of letters and digits only, matches the beginning of a word. The expression is the one of
 * `room_event_message_text_idx`, so the GIN index serves it. Filters narrow it: Rooms, authors, author type, dates.
 * Without words nor prefix, the filters alone list the most recent messages. Read through the caller's memberships,
 * so a Room they are not in is never scanned.
 */
export async function searchMessagesFullTextOfCaller(
  db: Db | Tx,
  auth: AuthContext,
  input: {
    words: string;
    prefix?: string | undefined;
    /** The prefix is an alternative to the words (`friday or pag`), not one more of them. */
    either?: boolean | undefined;
    roomIds?: string[] | undefined;
    authors?: Array<{ type: "user" | "agent"; id: string }> | undefined;
    authorType?: "user" | "agent" | undefined;
    after?: Date | undefined;
    before?: Date | undefined;
    limit: number;
  },
): Promise<FoundMessage[]> {
  if (input.roomIds?.length === 0 || input.authors?.length === 0) return [];
  const text = sql<string>`${roomEvent.payload} ->> 'text'`;
  const document = sql`to_tsvector('simple', ${text})`;
  const queries = [
    ...(input.words === "" ? [] : [sql`websearch_to_tsquery('simple', ${input.words})`]),
    ...(input.prefix === undefined ? [] : [sql`to_tsquery('simple', ${`${input.prefix}:*`})`]),
  ];
  const matches =
    input.either === true && queries.length === 2
      ? [sql`${document} @@ (${queries[0]} || ${queries[1]})`]
      : queries.map((query) => sql`${document} @@ ${query}`);
  const rows = await db
    .select({
      roomId: roomEvent.roomId,
      roomName: room.name,
      roomArchivedAt: room.archivedAt,
      seq: roomEvent.seq,
      authorType: roomEvent.authorType,
      authorId: roomEvent.authorId,
      createdAt: roomEvent.createdAt,
      text,
      role: roomMember.role,
      status: roomMember.status,
    })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .innerJoin(
      roomEvent,
      and(eq(roomEvent.roomId, roomMember.roomId), eq(roomEvent.workspaceId, roomMember.workspaceId)),
    )
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
        isSharedRoom,
        eq(roomEvent.type, "message.posted"),
        input.roomIds === undefined ? undefined : inArray(roomMember.roomId, input.roomIds),
        input.authorType === undefined ? undefined : eq(roomEvent.authorType, input.authorType),
        input.authors === undefined
          ? undefined
          : or(
              ...input.authors.map((author) =>
                and(eq(roomEvent.authorType, author.type), eq(roomEvent.authorId, author.id)),
              ),
            ),
        input.after === undefined ? undefined : gte(roomEvent.createdAt, input.after),
        input.before === undefined ? undefined : lt(roomEvent.createdAt, input.before),
        ...matches,
      ),
    )
    .orderBy(desc(roomEvent.createdAt), desc(roomEvent.seq))
    .limit(input.limit);
  return rows.flatMap((row) => {
    const type = row.authorType === "user" ? "user" : row.authorType === "agent" ? "agent" : null;
    if (type === null || row.authorId === null) return [];
    return [
      {
        roomId: row.roomId,
        roomName: row.roomName,
        roomArchived: row.roomArchivedAt !== null,
        seq: row.seq,
        author: { type, id: row.authorId },
        createdAt: row.createdAt,
        text: row.text,
        membership: { role: asRole(row.role), status: asStatus(row.status) },
      },
    ];
  });
}

/** ADR-0116: system admission reads only the Room its identity is scoped to. The caller holds its row lock. */
export async function findRoomMemoryFacts(db: Db | Tx, auth: WorkspaceScope, roomId: string) {
  const [row] = await db
    .select({ kind: room.kind, archivedAt: room.archivedAt, enabled: room.memoryEnabled, lastSeq: room.lastSeq })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), isKept));
  return (
    row && {
      kind: asKind(row.kind),
      archived: row.archivedAt !== null,
      memoryEnabled: row.enabled,
      lastSeq: row.lastSeq,
    }
  );
}

/** ADR-0116: worker discovery crosses workspaces for routing ids only; activities re-enter a scoped Room. */
export async function dangerouslyFindCheckpointRooms(db: Db, after: string | undefined, limit: number) {
  return db
    .select({ workspaceId: room.workspaceId, roomId: room.id, lastSeq: room.lastSeq })
    .from(room)
    .where(
      and(
        eq(room.kind, "room"),
        isNull(room.archivedAt),
        after ? gt(room.id, after) : undefined,
        sql`exists (select 1 from ${roomEvent} where ${roomEvent.roomId} = ${room.id} and ${roomEvent.workspaceId} = ${room.workspaceId} and ${roomEvent.type} = 'message.posted')`,
      ),
    )
    .orderBy(asc(room.id))
    .limit(limit);
}

/** ADR-0119: the rule an `approval.requested` says approved it. */
function isRuleRef(value: unknown): value is { ruleId: string; createdBy: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "ruleId" in value &&
    typeof value.ruleId === "string" &&
    "createdBy" in value &&
    typeof value.createdBy === "string"
  );
}

/** Launch pack: the id of the workspace's default Room, without a lock; `undefined` for a workspace without one. */
export async function findDefaultRoomId(db: Db | Tx, auth: AuthContext): Promise<string | undefined> {
  const [row] = await db
    .select({ id: room.id })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.isDefault, true)));
  return row?.id;
}

/**
 * #1410 (ADR-0175): writes the team's Room for a template, with `ON CONFLICT DO NOTHING` on the one active team Room
 * per template: `false` when one already is, written by an earlier or a simultaneous click. An archived team Room no
 * longer holds the template: its mark goes first, so restoring it later finds no active Room to collide with.
 */
export async function insertTeamRoom(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; name: string; createdAt: Date; teamTemplate: string },
): Promise<boolean> {
  await tx
    .update(room)
    .set({ teamTemplate: null, leadAgentId: null })
    .where(
      and(inWorkspace(room.workspaceId, auth), eq(room.teamTemplate, values.teamTemplate), isNotNull(room.archivedAt)),
    );
  const rows = await tx
    .insert(room)
    .values({ ...values, workspaceId: auth.workspaceId, createdBy: auth.userId })
    .onConflictDoNothing()
    .returning({ id: room.id });
  return rows.length > 0;
}

/** #1410 (ADR-0175): the active team Room of a template in the caller's workspace, and its lead agent. */
export async function findActiveTeamRoom(
  db: Db | Tx,
  auth: AuthContext,
  teamTemplate: string,
): Promise<{ id: string; leadAgentId: string | null } | undefined> {
  const [row] = await db
    .select({ id: room.id, leadAgentId: room.leadAgentId })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.teamTemplate, teamTemplate), isNull(room.archivedAt)));
  return row;
}

/**
 * #1410 (ADR-0175): when the lead agent of a team Room leaves it, the agent of the Room that entered first takes over,
 * by the seq of its latest `agent.added` in the Room's log (ADR-0010): an order every member sees, unlike two rows
 * written in the same millisecond. With none left, the Room has no lead. Runs in the removal's transaction, under the
 * Room's lock, after the agent's row is marked.
 */
export async function handOverTeamLead(tx: Tx, auth: AuthContext, roomId: string, agentId: string): Promise<void> {
  const entered = tx
    .select({ seq: sql`max(${roomEvent.seq})` })
    .from(roomEvent)
    .where(
      and(
        inWorkspace(roomEvent.workspaceId, auth),
        eq(roomEvent.roomId, roomId),
        eq(roomEvent.type, "agent.added"),
        sql`${roomEvent.payload}->>'agentId' = ${roomAgent.agentId}::text`,
      ),
    );
  const next = tx
    .select({ agentId: roomAgent.agentId })
    .from(roomAgent)
    .where(and(inWorkspace(roomAgent.workspaceId, auth), eq(roomAgent.roomId, roomId), eq(roomAgent.status, "active")))
    .orderBy(sql`(${entered})`, asc(roomAgent.id))
    .limit(1);
  await tx
    .update(room)
    .set({ leadAgentId: sql`(${next})` })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId), eq(room.leadAgentId, agentId)));
}

/**
 * #1410 (ADR-0175): a team Room without a lead takes the agent that enters it as its lead: the first of the template when
 * the Room is written, or the first to come back after all left. Runs in the entry's transaction, under the Room's lock.
 */
export async function claimTeamLead(tx: Tx, auth: AuthContext, roomId: string, agentId: string): Promise<void> {
  await tx
    .update(room)
    .set({ leadAgentId: agentId })
    .where(
      and(
        inWorkspace(room.workspaceId, auth),
        eq(room.id, roomId),
        isNotNull(room.teamTemplate),
        isNull(room.leadAgentId),
      ),
    );
}

/**
 * ADR-0094, ADR-0169: whether the Room is a personal conversation, deleted or not: what a run of it is does not change
 * when its owner deletes it while the run works, so a reply never goes the shared way for lack of access.
 */
export async function isPersonalConversation(db: Db | Tx, auth: AuthContext, roomId: string): Promise<boolean> {
  const [row] = await db
    .select({ kind: room.kind })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .limit(1);
  return row?.kind === "personal";
}

/** ADR-0169: the catalog agent a personal conversation was opened with, deleted or not; `undefined` for any other. */
export async function findConversationAgentId(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ agentId: room.agentId })
    .from(room)
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .limit(1);
  return row?.agentId ?? undefined;
}
