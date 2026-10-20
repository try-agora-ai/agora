import { and, asc, countDistinct, eq, inArray, ne, notExists, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { workspaceMember } from "../identity/index.ts";
import { collection, collectionGrant, collectionItem, connection, roomCollection } from "./library.schema.ts";

/** An active Collection of the workspace, without its items. */
export type CollectionRecord = { id: string; name: string; createdAt: Date };

/** One choice of a Collection, as the Core had it when it was chosen. */
export type CollectionItemRecord = {
  dataSourceId: string;
  /** `null` for the whole data source. */
  nodeId: string | null;
  title: string;
  /** `null` for the whole data source. */
  nodeKind: string | null;
};

const collectionColumns = { id: collection.id, name: collection.name, createdAt: collection.createdAt };
const isActive = eq(collection.status, "active");
const isActiveItem = eq(collectionItem.status, "active");

/** The active Collections of the caller's workspace, by name. A removed one is never read (ADR-0024). */
export async function listCollectionRecords(db: Db | Tx, auth: AuthContext): Promise<CollectionRecord[]> {
  return db
    .select(collectionColumns)
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), isActive))
    .orderBy(asc(sql`lower(${collection.name})`), asc(collection.id));
}

/** The active Collection of the caller's workspace; `undefined` when there is none with this id in it. */
export async function findCollectionRecord(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<CollectionRecord | undefined> {
  const [row] = await db
    .select(collectionColumns)
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), isActive, eq(collection.id, collectionId)))
    .limit(1);
  return row;
}

/**
 * The active Collection, its row locked until the transaction ends: two changes to it take turns, and a grant waits
 * for a removal in progress. It comes after the workspace row (ADR-0026, order of locks).
 */
export async function lockCollectionRecord(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<CollectionRecord | undefined> {
  const [row] = await tx
    .select(collectionColumns)
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), isActive, eq(collection.id, collectionId)))
    .for("update");
  return row;
}

/**
 * The active Collection, its row held in share mode until the transaction ends: a link to a Room (#248) and a removal
 * take turns, while two links of the same Collection to different Rooms do not wait for each other. It comes after the
 * Room's row (ADR-0026, order of locks), which a removal never takes.
 */
export async function holdCollectionRecord(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<CollectionRecord | undefined> {
  const [row] = await tx
    .select(collectionColumns)
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), isActive, eq(collection.id, collectionId)))
    .for("share");
  return row;
}

/** Whether an active Collection of the caller's workspace, other than `exceptId`, has this name in any case. */
export async function isCollectionNameTaken(
  db: Db | Tx,
  auth: AuthContext,
  name: string,
  exceptId?: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(
      and(
        inWorkspace(collection.workspaceId, auth),
        isActive,
        sql`lower(${collection.name}) = lower(${name})`,
        exceptId === undefined ? undefined : ne(collection.id, exceptId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function insertCollection(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; name: string; now: Date },
): Promise<void> {
  await tx.insert(collection).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    name: values.name,
    createdBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

export async function setCollectionName(tx: Tx, auth: AuthContext, collectionId: string, name: string): Promise<void> {
  await tx
    .update(collection)
    .set({ name })
    .where(and(inWorkspace(collection.workspaceId, auth), eq(collection.id, collectionId)));
}

/** Marks the Collection removed; the row and its items stay (ADR-0024), and its name is free again. */
export async function markCollectionRemoved(tx: Tx, auth: AuthContext, collectionId: string, now: Date): Promise<void> {
  await tx
    .update(collection)
    .set({ status: "removed", removedAt: now })
    .where(and(inWorkspace(collection.workspaceId, auth), eq(collection.id, collectionId), isActive));
}

/** The active items of each Collection among `collectionIds`, by title. */
export async function listItemRecords(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<Map<string, CollectionItemRecord[]>> {
  const byCollection = new Map<string, CollectionItemRecord[]>(collectionIds.map((id) => [id, []]));
  if (collectionIds.length === 0) return byCollection;
  const rows = await db
    .select({
      collectionId: collectionItem.collectionId,
      dataSourceId: collectionItem.dataSourceId,
      nodeId: collectionItem.nodeId,
      title: collectionItem.title,
      nodeKind: collectionItem.nodeKind,
    })
    .from(collectionItem)
    .where(
      and(
        inWorkspace(collectionItem.workspaceId, auth),
        isActiveItem,
        inArray(collectionItem.collectionId, collectionIds),
      ),
    )
    .orderBy(asc(sql`lower(${collectionItem.title})`), asc(collectionItem.id));
  for (const { collectionId, ...item } of rows) byCollection.get(collectionId)?.push(item);
  return byCollection;
}

/** How far an active Collection reaches: the people given access to it, besides the Owners, and the Rooms it is in. */
export type CollectionReach = { peopleWithAccess: number; roomCount: number };

/**
 * #285: the reach of every active Collection of the caller's workspace, in one query. An Owner always has access, so
 * the grant of a member made Owner is not one more person (#279, the page of the Collection does the same).
 */
export async function countCollectionReach(db: Db | Tx, auth: AuthContext): Promise<Map<string, CollectionReach>> {
  const ownerNow = db
    .select({ userId: workspaceMember.userId })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, collectionGrant.workspaceId),
        eq(workspaceMember.userId, collectionGrant.userId),
        eq(workspaceMember.status, "active"),
        eq(workspaceMember.role, "owner"),
      ),
    );
  const rows = await db
    .select({
      id: collection.id,
      peopleWithAccess: countDistinct(collectionGrant.id),
      roomCount: countDistinct(roomCollection.id),
    })
    .from(collection)
    .leftJoin(
      collectionGrant,
      and(
        eq(collectionGrant.workspaceId, collection.workspaceId),
        eq(collectionGrant.collectionId, collection.id),
        eq(collectionGrant.status, "active"),
        notExists(ownerNow),
      ),
    )
    .leftJoin(
      roomCollection,
      and(
        eq(roomCollection.workspaceId, collection.workspaceId),
        eq(roomCollection.collectionId, collection.id),
        eq(roomCollection.status, "active"),
      ),
    )
    .where(and(inWorkspace(collection.workspaceId, auth), isActive))
    .groupBy(collection.id);
  return new Map(rows.map(({ id, ...reach }) => [id, reach]));
}

/** The kinds of Connection, in the order a screen names them: "Notion, Google Drive and Files". */
const CONNECTION_KINDS = ["notion", "google_drive", "files"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** Where the items of a Collection come from, and how many active items it has. */
export type CollectionOrigin = { connectionKinds: ConnectionKind[]; itemCount: number };

/**
 * #285: the origin of each Collection among `collectionIds`, in one query: the kinds of the Connections whose data
 * sources its active items are in. A data source no Connection of the workspace holds says nothing.
 */
export async function listCollectionOrigins(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<Map<string, CollectionOrigin>> {
  const origins = new Map<string, CollectionOrigin>(
    collectionIds.map((id) => [id, { connectionKinds: [], itemCount: 0 }]),
  );
  if (collectionIds.length === 0) return origins;
  const rows = await db
    .select({
      collectionId: collectionItem.collectionId,
      itemCount: countDistinct(collectionItem.id),
      kinds: sql<Array<string | null>>`array_agg(distinct ${connection.kind})`,
    })
    .from(collectionItem)
    .leftJoin(
      connection,
      and(
        eq(connection.workspaceId, collectionItem.workspaceId),
        eq(connection.dataSourceId, collectionItem.dataSourceId),
      ),
    )
    .where(
      and(
        inWorkspace(collectionItem.workspaceId, auth),
        isActiveItem,
        inArray(collectionItem.collectionId, collectionIds),
      ),
    )
    .groupBy(collectionItem.collectionId);
  for (const row of rows) {
    origins.set(row.collectionId, {
      connectionKinds: CONNECTION_KINDS.filter((kind) => row.kinds.includes(kind)),
      itemCount: row.itemCount,
    });
  }
  return origins;
}

export async function insertItems(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  items: Array<CollectionItemRecord & { id: string }>,
  now: Date,
): Promise<void> {
  if (items.length === 0) return;
  await tx.insert(collectionItem).values(
    items.map((item) => ({
      ...item,
      workspaceId: auth.workspaceId,
      collectionId,
      createdAt: now,
      status: "active",
    })),
  );
}

/** Marks removed the active item of the Collection that chose this node, or the whole data source with `null`. */
export async function markItemRemoved(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  item: { dataSourceId: string; nodeId: string | null },
  now: Date,
): Promise<void> {
  await tx
    .update(collectionItem)
    .set({ status: "removed", removedAt: now })
    .where(
      and(
        inWorkspace(collectionItem.workspaceId, auth),
        eq(collectionItem.collectionId, collectionId),
        isActiveItem,
        eq(collectionItem.dataSourceId, item.dataSourceId),
        sql`${collectionItem.nodeId} is not distinct from ${item.nodeId}`,
      ),
    );
}

// The unique index of migration 0017 that keeps one active Collection per name in a workspace.
const NAME_CONSTRAINT = "collection_workspace_id_name_active_key";

/** Whether `error` is the database refusing a second active Collection with the same name. */
export function isCollectionNameConflict(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null && "constraint" in cause && cause.constraint === NAME_CONSTRAINT;
}
