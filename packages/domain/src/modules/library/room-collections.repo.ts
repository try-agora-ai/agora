import { and, asc, count, countDistinct, eq, inArray, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { collection, collectionItem, roomCollection } from "./library.schema.ts";
import type { RoomSearchItem } from "./search-labels.ts";

/** A Collection linked to the Room: its current name, and who linked it and when. */
export type RoomCollectionRecord = { collectionId: string; name: string; linkedBy: string; linkedAt: Date };

const isActive = eq(roomCollection.status, "active");

/** The Collections linked to the Room, by name. A Collection is never removed while linked (#248). */
export async function listRoomCollectionRecords(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<RoomCollectionRecord[]> {
  return db
    .select({
      collectionId: roomCollection.collectionId,
      name: collection.name,
      linkedBy: roomCollection.linkedBy,
      linkedAt: roomCollection.createdAt,
    })
    .from(roomCollection)
    .innerJoin(
      collection,
      and(eq(collection.workspaceId, roomCollection.workspaceId), eq(collection.id, roomCollection.collectionId)),
    )
    .where(and(inWorkspace(roomCollection.workspaceId, auth), isActive, eq(roomCollection.roomId, roomId)))
    .orderBy(asc(sql`lower(${collection.name})`), asc(collection.id));
}

/**
 * #250: the active items of the active Collections linked to the Room now, what its search may see. Read at each
 * search, so a Collection unlinked during a run is gone from its next one. #307: each with its Collection, what G2
 * labels the chunks by.
 */
export async function listRoomSearchItems(db: Db | Tx, auth: AuthContext, roomId: string): Promise<RoomSearchItem[]> {
  return db
    .selectDistinct({
      collectionId: collectionItem.collectionId,
      dataSourceId: collectionItem.dataSourceId,
      nodeId: collectionItem.nodeId,
    })
    .from(roomCollection)
    .innerJoin(
      collection,
      and(eq(collection.workspaceId, roomCollection.workspaceId), eq(collection.id, roomCollection.collectionId)),
    )
    .innerJoin(
      collectionItem,
      and(
        eq(collectionItem.workspaceId, roomCollection.workspaceId),
        eq(collectionItem.collectionId, roomCollection.collectionId),
      ),
    )
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        eq(collection.status, "active"),
        eq(collectionItem.status, "active"),
      ),
    )
    .orderBy(asc(collectionItem.dataSourceId), asc(collectionItem.nodeId), asc(collectionItem.collectionId));
}

/** #250: whether any Collection is linked to the Room now: the run offers its search only then. */
export async function hasRoomCollections(db: Db | Tx, auth: AuthContext, roomId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: roomCollection.id })
    .from(roomCollection)
    .where(and(inWorkspace(roomCollection.workspaceId, auth), isActive, eq(roomCollection.roomId, roomId)))
    .limit(1);
  return row !== undefined;
}

/** Whether the Collection is linked to the Room now. */
export async function isCollectionLinked(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  collectionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: roomCollection.id })
    .from(roomCollection)
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        eq(roomCollection.collectionId, collectionId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** How many Rooms the Collection is linked to now. */
export async function countRoomsUsing(db: Db | Tx, auth: AuthContext, collectionId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(roomCollection)
    .where(and(inWorkspace(roomCollection.workspaceId, auth), isActive, eq(roomCollection.collectionId, collectionId)));
  return row?.n ?? 0;
}

/** #429: the Rooms the Collection is linked to now, each once. */
export async function listRoomIdsUsing(db: Db | Tx, auth: AuthContext, collectionId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ roomId: roomCollection.roomId })
    .from(roomCollection)
    .where(and(inWorkspace(roomCollection.workspaceId, auth), isActive, eq(roomCollection.collectionId, collectionId)));
  return rows.map((row) => row.roomId);
}

/** #316: how many Rooms use any of the Collections, and how many of them are linked to a Room. */
export async function countRoomsUsingAny(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<{ roomCount: number; collectionCount: number }> {
  if (collectionIds.length === 0) return { roomCount: 0, collectionCount: 0 };
  const [row] = await db
    .select({
      roomCount: countDistinct(roomCollection.roomId),
      collectionCount: countDistinct(roomCollection.collectionId),
    })
    .from(roomCollection)
    .where(
      and(inWorkspace(roomCollection.workspaceId, auth), isActive, inArray(roomCollection.collectionId, collectionIds)),
    );
  return { roomCount: row?.roomCount ?? 0, collectionCount: row?.collectionCount ?? 0 };
}

export async function insertRoomCollection(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; collectionId: string; now: Date },
): Promise<void> {
  await tx.insert(roomCollection).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    roomId: values.roomId,
    collectionId: values.collectionId,
    linkedBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

/** Marks the link unlinked by the caller and keeps the row (ADR-0024); `false` when the Collection was not linked. */
export async function markRoomCollectionRemoved(
  tx: Tx,
  auth: AuthContext,
  values: { roomId: string; collectionId: string; now: Date },
): Promise<boolean> {
  const rows = await tx
    .update(roomCollection)
    .set({ status: "removed", removedBy: auth.userId, removedAt: values.now })
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, values.roomId),
        eq(roomCollection.collectionId, values.collectionId),
      ),
    )
    .returning({ id: roomCollection.id });
  return rows.length > 0;
}

/**
 * #308, G4: the active Collections linked to the Room, their rows held in share mode until the transaction ends, after
 * the Room's row (ADR-0026, order of locks). A change of a Collection's items holds its row for update first
 * (`holdCollectionForChange`), so the post that holds them and that change take turns: the post reads the items as
 * the change left them, or the change waits for the post.
 */
export async function holdRoomCollections(tx: Tx, auth: AuthContext, roomId: string): Promise<void> {
  await tx
    .select({ id: collection.id })
    .from(collection)
    .innerJoin(
      roomCollection,
      and(eq(roomCollection.workspaceId, collection.workspaceId), eq(roomCollection.collectionId, collection.id)),
    )
    .where(
      and(
        inWorkspace(collection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        eq(collection.status, "active"),
      ),
    )
    .orderBy(asc(collection.id))
    .for("share", { of: collection });
}
