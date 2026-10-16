import { and, asc, desc, eq, gt, lt, ne, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { MemberChangeType, RoomEvent, RoomEventAuthor } from "./room-event.ts";
import { auditEntry, room, roomEvent, roomMember } from "./rooms.schema.ts";

export type RoomRole = "admin" | "member";
// Every read below takes only `active` rows; a `removed` row is the record of a past participation (ADR-0024).
type RoomMemberStatus = "active";

export type RoomView = { id: string; name: string; createdAt: Date };
export type Membership = { role: RoomRole; status: RoomMemberStatus };

const asRole = (role: string): RoomRole => {
  // The check constraint on room_member.role allows only these two.
  if (role === "admin" || role === "member") return role;
  throw new Error(`room_member.role has an unknown value: ${role}`);
};

const asStatus = (status: string): RoomMemberStatus => {
  if (status === "active") return status;
  throw new Error(`room_member.status has an unknown value: ${status}`);
};

export async function insertRoom(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; name: string; createdAt: Date; isDefault?: boolean },
): Promise<RoomView> {
  const [row] = await tx
    .insert(room)
    .values({ ...values, workspaceId: auth.workspaceId, createdBy: auth.userId })
    .returning({ id: room.id, name: room.name, createdAt: room.createdAt });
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

/** The Room in the caller's workspace and the caller's membership in it (`null` when not a member). */
export async function findRoomWithMembership(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<{ room: RoomView; membership: Membership | null } | undefined> {
  const [row] = await db
    .select({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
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
        eq(roomMember.status, "active"),
      ),
    )
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .limit(1);
  if (!row) return undefined;
  const membership = row.role && row.status ? { role: asRole(row.role), status: asStatus(row.status) } : null;
  return { room: { id: row.id, name: row.name, createdAt: row.createdAt }, membership };
}

/** The Rooms the caller is an active member of, the most recent activity first (for now, the creation). */
export async function listRoomsOfCaller(db: Db, auth: AuthContext): Promise<RoomView[]> {
  return db
    .select({ id: room.id, name: room.name, createdAt: room.createdAt })
    .from(roomMember)
    .innerJoin(room, and(eq(room.id, roomMember.roomId), eq(room.workspaceId, roomMember.workspaceId)))
    .where(
      and(
        inWorkspace(roomMember.workspaceId, auth),
        eq(roomMember.userId, auth.userId),
        eq(roomMember.status, "active"),
      ),
    )
    .orderBy(desc(room.createdAt), desc(room.id));
}

export async function listMembers(
  db: Db,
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

const activeMember = (auth: AuthContext, roomId: string, userId: string) =>
  and(
    inWorkspace(roomMember.workspaceId, auth),
    eq(roomMember.roomId, roomId),
    eq(roomMember.userId, userId),
    eq(roomMember.status, "active"),
  );

/** A person's active membership in the Room, read in the transaction that holds the Room's lock. */
export async function findMembership(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userId: string,
): Promise<Membership | null> {
  const [row] = await tx
    .select({ role: roomMember.role, status: roomMember.status })
    .from(roomMember)
    .where(activeMember(auth, roomId, userId));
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

/** Ends the participation by marking the row, never deleting it (ADR-0024); `member.removed` tells the Room. */
export async function markMemberRemoved(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  userId: string,
  removedAt: Date,
): Promise<void> {
  await tx
    .update(roomMember)
    .set({ status: "removed", removedAt })
    .where(activeMember(auth, roomId, userId));
}

/** The Rooms the person is an active member of, by id: the order a removal locks them in, so two never deadlock. */
export async function listRoomIdsOfPerson(tx: Tx, auth: AuthContext, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ roomId: roomMember.roomId })
    .from(roomMember)
    .where(
      and(inWorkspace(roomMember.workspaceId, auth), eq(roomMember.userId, userId), eq(roomMember.status, "active")),
    )
    .orderBy(asc(roomMember.roomId));
  return rows.map((row) => row.roomId);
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

/** `SELECT ... FOR UPDATE` on the Room row (ADR-0010): appendEvent holds it until the commit. */
export async function lockRoom(tx: Tx, auth: AuthContext, roomId: string): Promise<boolean> {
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

/** Increments the Room's counter and returns the new value: the seq of the event about to be inserted. */
export async function incrementLastSeq(tx: Tx, auth: AuthContext, roomId: string): Promise<number> {
  const [row] = await tx
    .update(room)
    .set({ lastSeq: sql`${room.lastSeq} + 1` })
    .where(and(inWorkspace(room.workspaceId, auth), eq(room.id, roomId)))
    .returning({ lastSeq: room.lastSeq });
  if (!row) throw new Error("incrementLastSeq: the locked Room row was not found");
  return row.lastSeq;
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
  if (row.authorType === "user" && row.authorId) return { type: "user", id: row.authorId };
  // `agent` and `system` have no writer yet; each arrives with the issue that writes it.
  throw new Error(`room_event has an author this code does not read yet: ${row.authorType}`);
}

const MEMBER_CHANGES: ReadonlySet<string> = new Set<MemberChangeType>([
  "member.added",
  "member.removed",
  "member.promoted",
  "member.demoted",
]);
const isMemberChange = (type: string): type is MemberChangeType => MEMBER_CHANGES.has(type);

function toRoomEvent(row: EventRow): RoomEvent {
  const base = { seq: row.seq, eventId: row.eventId, author: authorOf(row), createdAt: row.createdAt };
  const { payload } = row;
  const field = (name: string): unknown =>
    typeof payload === "object" && payload !== null ? Object.getOwnPropertyDescriptor(payload, name)?.value : undefined;
  if (row.type === "message.posted") {
    const text = field("text");
    if (typeof text !== "string") throw new Error("A message.posted event has no text");
    return { ...base, type: "message.posted", payload: { text } };
  }
  if (isMemberChange(row.type)) {
    const userId = field("userId");
    const name = field("name");
    if (typeof userId !== "string" || typeof name !== "string") throw new Error(`A ${row.type} event has no person`);
    return { ...base, type: row.type, payload: { userId, name } };
  }
  if (row.type === "room.renamed") {
    const name = field("name");
    if (typeof name !== "string") throw new Error("A room.renamed event has no name");
    return { ...base, type: "room.renamed", payload: { name } };
  }
  // The other types of the check constraint have no writer yet; each arrives with the issue that writes it.
  throw new Error(`room_event has a type this code does not read yet: ${row.type}`);
}

export async function findEventByEventId(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  eventId: string,
): Promise<RoomEvent | undefined> {
  const [row] = await tx
    .select(eventColumns)
    .from(roomEvent)
    .where(and(inWorkspace(roomEvent.workspaceId, auth), eq(roomEvent.roomId, roomId), eq(roomEvent.eventId, eventId)));
  return row ? toRoomEvent(row) : undefined;
}

/** Only appendEvent calls it, after locking the Room and taking the seq from its counter (ADR-0010). */
export async function insertEvent(
  tx: Tx,
  auth: AuthContext,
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
      authorId: event.author.id,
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
  auth: AuthContext,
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

/** When the person last opened the Room as an Owner reading it, `null` if never. */
export async function findLastOwnerOpening(tx: Tx, auth: AuthContext, roomId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ createdAt: auditEntry.createdAt })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "owner.room_opened"),
        eq(auditEntry.actorId, auth.userId),
        eq(auditEntry.roomId, roomId),
      ),
    )
    .orderBy(desc(auditEntry.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}

/** Appends an `owner.room_opened` entry for the caller; the log of audit only receives inserts. */
export async function insertOwnerOpening(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; createdAt: Date },
): Promise<void> {
  await tx.insert(auditEntry).values({
    ...values,
    workspaceId: auth.workspaceId,
    type: "owner.room_opened",
    actorId: auth.userId,
  });
}

export type OwnerOpeningRow = { userId: string; roomId: string; roomName: string; openedAt: Date };

/** The openings of Rooms by Owners in the caller's workspace, the most recent first, optionally of one Room or Owner. */
export async function listOwnerOpenings(
  db: Db,
  auth: AuthContext,
  filter: { roomId?: string | undefined; userId?: string | undefined; limit: number },
): Promise<OwnerOpeningRow[]> {
  return db
    .select({
      userId: auditEntry.actorId,
      roomId: auditEntry.roomId,
      roomName: room.name,
      openedAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .innerJoin(room, and(eq(room.id, auditEntry.roomId), eq(room.workspaceId, auditEntry.workspaceId)))
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "owner.room_opened"),
        filter.roomId === undefined ? undefined : eq(auditEntry.roomId, filter.roomId),
        filter.userId === undefined ? undefined : eq(auditEntry.actorId, filter.userId),
      ),
    )
    .orderBy(desc(auditEntry.createdAt), desc(auditEntry.id))
    .limit(filter.limit);
}

/** Every Room of the caller's workspace, the most recent first: "All rooms", only for an Owner (#21). */
export async function listRoomsOfWorkspace(db: Db, auth: AuthContext): Promise<RoomView[]> {
  return db
    .select({ id: room.id, name: room.name, createdAt: room.createdAt })
    .from(room)
    .where(inWorkspace(room.workspaceId, auth))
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
