import { and, asc, countDistinct, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { collection, collectionItem, roomCollection } from "./library.schema.ts";
import type { RoomSearchItem } from "./search-labels.ts";

/** A Collection linked to the Room: its current name, and who linked it and when. */
export type RoomCollectionRecord = { collectionId: string; name: string; linkedBy: string; linkedAt: Date };

const isActive = eq(roomCollection.status, "active");

/**
 * #755 (ADR-0082): the rows of the Room an agent reaches: those it brought, and, until the Rooms stop choosing
 * Collections (K6), an admin's links, which every agent of the Room searches as before.
 */
const reachedBy = (agentId: string) => or(eq(roomCollection.agentId, agentId), isNull(roomCollection.agentId));

/**
 * The Collections linked to the Room, by name, each once: #754, an admin's link and each agent that brought it have a
 * row of their own, and the first one says who linked it. A Collection is never removed while linked (#248).
 */
export async function listRoomCollectionRecords(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
): Promise<RoomCollectionRecord[]> {
  const rows = await db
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
    .orderBy(asc(sql`lower(${collection.name})`), asc(collection.id), asc(roomCollection.createdAt));
  return rows.filter((row, index) => rows[index - 1]?.collectionId !== row.collectionId);
}

/**
 * #250: the active items of the active Collections linked to the Room now, what its search may see. Read at each
 * search, so a Collection unlinked during a run is gone from its next one. #307: each with its Collection, what G2
 * labels the chunks by. #755: of the Collections `agentId` reaches there, never another agent's.
 */
export async function listRoomSearchItems(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<RoomSearchItem[]> {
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
        reachedBy(agentId),
        eq(collection.status, "active"),
        eq(collectionItem.status, "active"),
      ),
    )
    .orderBy(asc(collectionItem.dataSourceId), asc(collectionItem.nodeId), asc(collectionItem.collectionId));
}

/**
 * #250: whether any Collection is linked to the Room now: the run offers its search only then. #755: one `agentId`
 * reaches there.
 */
export async function hasRoomCollections(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: roomCollection.id })
    .from(roomCollection)
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        reachedBy(agentId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Whether an admin linked the Collection to the Room, and it is linked now; #754: an agent's row is not that. */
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
        isNull(roomCollection.agentId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** How many Rooms the Collection is linked to now, each once, by an admin or by an agent. */
export async function countRoomsUsing(db: Db | Tx, auth: AuthContext, collectionId: string): Promise<number> {
  const [row] = await db
    .select({ n: countDistinct(roomCollection.roomId) })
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

/**
 * Marks the admin's link unlinked by the caller and keeps the row (ADR-0024); `false` when the Collection was not
 * linked by an admin. #754: the rows of the agents that brought it stay, until the agent leaves.
 */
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
        isNull(roomCollection.agentId),
      ),
    )
    .returning({ id: roomCollection.id });
  return rows.length > 0;
}

/** #754 (ADR-0082): the Collections in the Room now, each once, whoever brought them: what an agent entering adds to. */
export async function listRoomCollectionIds(db: Db | Tx, auth: AuthContext, roomId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ collectionId: roomCollection.collectionId })
    .from(roomCollection)
    .where(and(inWorkspace(roomCollection.workspaceId, auth), isActive, eq(roomCollection.roomId, roomId)));
  return rows.map((row) => row.collectionId);
}

/** #754: the agent brings its Collections into the Room, a row each, by the admin who added it. */
export async function insertAgentRoomCollections(
  tx: Tx,
  auth: AuthContext,
  values: { roomId: string; agentId: string; collectionIds: readonly string[]; now: Date },
): Promise<void> {
  if (values.collectionIds.length === 0) return;
  await tx.insert(roomCollection).values(
    values.collectionIds.map((collectionId) => ({
      id: uuidv7(values.now),
      workspaceId: auth.workspaceId,
      roomId: values.roomId,
      collectionId,
      agentId: values.agentId,
      linkedBy: auth.userId,
      createdAt: values.now,
      status: "active",
    })),
  );
}

/**
 * #754: the agent leaves the Room and takes its rows, marked removed by the caller and kept (ADR-0024); the Collections
 * they were. Another agent's row, or an admin's link, of the same Collection stays.
 */
export async function markAgentRoomCollectionsRemoved(
  tx: Tx,
  auth: AuthContext,
  values: { roomId: string; agentId: string; now: Date },
): Promise<string[]> {
  const rows = await tx
    .update(roomCollection)
    .set({ status: "removed", removedBy: auth.userId, removedAt: values.now })
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, values.roomId),
        eq(roomCollection.agentId, values.agentId),
      ),
    )
    .returning({ collectionId: roomCollection.collectionId });
  return rows.map((row) => row.collectionId);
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

/** #754: whether an agent of the Room brought the Collection into it, and keeps it there now. */
export async function isCollectionBroughtByAgent(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  collectionId: string,
): Promise<boolean> {
  const rows = await db
    .select({ agents: countDistinct(roomCollection.agentId) })
    .from(roomCollection)
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        eq(roomCollection.collectionId, collectionId),
        isNotNull(roomCollection.agentId),
      ),
    );
  // An aggregate answers one row.
  return rows.reduce((total, row) => total + row.agents, 0) > 0;
}

/** #755 (ADR-0082): the Collections `agentId` reaches in the Room now, by id, with their names now. */
export async function listCollectionsReachedBy(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<Array<{ collectionId: string; name: string }>> {
  return db
    .selectDistinct({ collectionId: roomCollection.collectionId, name: collection.name })
    .from(roomCollection)
    .innerJoin(
      collection,
      and(eq(collection.workspaceId, roomCollection.workspaceId), eq(collection.id, roomCollection.collectionId)),
    )
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        reachedBy(agentId),
      ),
    )
    .orderBy(asc(roomCollection.collectionId));
}

/** #757: the Collections the agent keeps in the Room now, by id. */
export async function listAgentRoomCollectionIds(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<string[]> {
  const rows = await db
    .select({ collectionId: roomCollection.collectionId })
    .from(roomCollection)
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, roomId),
        eq(roomCollection.agentId, agentId),
      ),
    )
    .orderBy(asc(roomCollection.collectionId));
  return rows.map((row) => row.collectionId);
}

/** #757: the agent's rows of `collectionIds` in the Room, marked removed by the caller (ADR-0024). */
export async function markAgentRoomCollectionsLeft(
  tx: Tx,
  auth: AuthContext,
  values: { roomId: string; agentId: string; collectionIds: readonly string[]; now: Date },
): Promise<void> {
  await tx
    .update(roomCollection)
    .set({ status: "removed", removedBy: auth.userId, removedAt: values.now })
    .where(
      and(
        inWorkspace(roomCollection.workspaceId, auth),
        isActive,
        eq(roomCollection.roomId, values.roomId),
        eq(roomCollection.agentId, values.agentId),
        inArray(roomCollection.collectionId, [...values.collectionIds]),
      ),
    );
}
