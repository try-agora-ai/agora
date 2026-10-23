import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { auditEntry, room } from "./rooms.schema.ts";

// The log of audit (ADR-0031): only inserts and reads, never an update or a delete.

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
      // The Room joined below; audit_entry.room_id is nullable since the access entries (#245).
      roomId: room.id,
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

/** Every Owner with an `owner.room_opened` entry in the caller's workspace, however old: who the filter offers. */
export async function listOwnersWithOpenings(db: Db, auth: AuthContext): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: auditEntry.actorId })
    .from(auditEntry)
    .where(and(inWorkspace(auditEntry.workspaceId, auth), eq(auditEntry.type, "owner.room_opened")));
  return rows.map((row) => row.userId);
}

type AccessEntryType = "access.granted" | "access.revoked";

/** Appends an entry for an Owner granting or revoking a person's access to a Collection (#245, ADR-0045). */
export async function insertAccessEntry(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; type: AccessEntryType; collectionId: string; subjectId: string; createdAt: Date },
): Promise<void> {
  await tx.insert(auditEntry).values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId });
}

export type AccessEntryRow = { type: AccessEntryType; actorId: string; subjectId: string; createdAt: Date };

/** The grants and revocations of access to the Collection, the oldest first. */
export async function listAccessEntries(db: Db, auth: AuthContext, collectionId: string): Promise<AccessEntryRow[]> {
  const rows = await db
    .select({
      type: auditEntry.type,
      actorId: auditEntry.actorId,
      subjectId: auditEntry.subjectId,
      createdAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        inArray(auditEntry.type, ["access.granted", "access.revoked"]),
        eq(auditEntry.collectionId, collectionId),
      ),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
  return rows.map((row) => {
    // audit_entry_subject_check: an access entry always has its type among these two and a subject.
    if ((row.type !== "access.granted" && row.type !== "access.revoked") || row.subjectId === null) {
      throw new Error("audit_entry has an access entry without its type or subject");
    }
    return { type: row.type, actorId: row.actorId, subjectId: row.subjectId, createdAt: row.createdAt };
  });
}

/**
 * #303: appends one `access.requested` entry per Collection of an admin's request for a person's access, keyed by the
 * request's `eventId`. The unique key on the workspace, the `eventId` and the Collection refuses a second write of
 * the same request; the caller looks for it first, by `holdAccessRequest`, to answer a resend or refuse a conflict.
 */
export async function insertAccessRequest(
  tx: Tx,
  auth: AuthContext,
  values: {
    eventId: string;
    roomId: string;
    subjectId: string;
    collectionIds: string[];
    ids: string[];
    createdAt: Date;
  },
): Promise<void> {
  await tx.insert(auditEntry).values(
    values.collectionIds.map((collectionId, index) => {
      const id = values.ids[index];
      if (!id) throw new Error("an access request has fewer ids than Collections");
      return {
        id,
        workspaceId: auth.workspaceId,
        type: "access.requested",
        actorId: auth.userId,
        roomId: values.roomId,
        collectionId,
        subjectId: values.subjectId,
        eventId: values.eventId,
        createdAt: values.createdAt,
      };
    }),
  );
}

/** #303: the entries of the access request sent with `eventId`, if any: the Room, the person and each Collection. */
export async function findAccessRequest(
  db: Db | Tx,
  auth: AuthContext,
  eventId: string,
): Promise<Array<{ roomId: string; subjectId: string; collectionId: string }>> {
  const rows = await db
    .select({ roomId: auditEntry.roomId, subjectId: auditEntry.subjectId, collectionId: auditEntry.collectionId })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "access.requested"),
        eq(auditEntry.eventId, eventId),
      ),
    )
    .orderBy(asc(auditEntry.collectionId));
  return rows.map((row) => {
    // audit_entry_subject_check: an access request always has its Room, Collection and subject.
    if (row.roomId === null || row.subjectId === null || row.collectionId === null) {
      throw new Error("audit_entry has an access request without its Room, Collection or subject");
    }
    return { roomId: row.roomId, subjectId: row.subjectId, collectionId: row.collectionId };
  });
}

/**
 * #303: the entries of the request with `eventId`, read under a lock of that `eventId` in the workspace (ADR-0053: an
 * `eventId` is unique in the workspace). The Room's lock does not cover two requests in different Rooms, and the
 * unique key covers only the same Collection: with the lock, the second request waits for the first to commit and
 * finds its entries. It is an advisory lock, taken after the Room's and before anything else, so it stays out of the
 * order of locks of ADR-0026.
 */
export async function holdAccessRequest(tx: Tx, auth: AuthContext, eventId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`access-request:${auth.workspaceId}:${eventId}`}, 0))`,
  );
  return findAccessRequest(tx, auth, eventId);
}
