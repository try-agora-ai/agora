import { and, desc, eq } from "drizzle-orm";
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

/** Every Owner with an `owner.room_opened` entry in the caller's workspace, however old: who the filter offers. */
export async function listOwnersWithOpenings(db: Db, auth: AuthContext): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: auditEntry.actorId })
    .from(auditEntry)
    .where(and(inWorkspace(auditEntry.workspaceId, auth), eq(auditEntry.type, "owner.room_opened")));
  return rows.map((row) => row.userId);
}
