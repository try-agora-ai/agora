import { and, asc, countDistinct, eq, exists, inArray, ne, notExists, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { agent } from "../agents/index.ts";
import { workspaceMember } from "../identity/index.ts";
import {
  agentVersionCollection,
  collection,
  collectionGrant,
  collectionItem,
  connection,
  roomCollection,
} from "./library.schema.ts";

/** An active Collection of the workspace, without its items. */
export type CollectionRecord = {
  id: string;
  name: string;
  description: string;
  audience: string;
  createdAt: Date;
  /** #946: the workspace's Company, which stays open, keeps its name and is never removed. */
  isCompany: boolean;
};

/** One choice of a Collection, as the Core had it when it was chosen. */
export type CollectionItemRecord = {
  dataSourceId: string;
  /** `null` for the whole data source. */
  nodeId: string | null;
  title: string;
  /** `null` for the whole data source. */
  nodeKind: string | null;
};

const collectionColumns = {
  id: collection.id,
  name: collection.name,
  description: collection.description,
  audience: collection.audience,
  createdAt: collection.createdAt,
  isCompany: collection.isCompany,
};
const isActive = eq(collection.status, "active");
const isActiveItem = eq(collectionItem.status, "active");

/** The active Collections of the caller's workspace, by name. A removed one is never read (ADR-0024). */
export async function listCollectionRecords(db: Db | Tx, auth: WorkspaceScope): Promise<CollectionRecord[]> {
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
 * #304: the names of the Collections of the caller's workspace by id, removed ones included: a Collection removed
 * from the Library can still be in a Room's entry requirement (ADR-0053), and an event names what the person lacks.
 */
export async function findCollectionNames(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: readonly string[],
): Promise<Map<string, string>> {
  if (collectionIds.length === 0) return new Map();
  const rows = await db
    .select({ id: collection.id, name: collection.name })
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), inArray(collection.id, [...collectionIds])));
  return new Map(rows.map((row) => [row.id, row.name]));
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
  values: {
    id: string;
    name: string;
    description: string;
    audience: "open" | "restricted";
    now: Date;
    isCompany?: boolean;
  },
): Promise<void> {
  await tx.insert(collection).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    name: values.name,
    description: values.description,
    audience: values.audience,
    isCompany: values.isCompany ?? false,
    createdBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

export async function setCollectionName(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  name: string,
  description?: string,
): Promise<void> {
  await tx
    .update(collection)
    .set({ name, description })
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
  auth: WorkspaceScope,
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
      // ADR-0105: a person with a grant of their own and one through a group is one person.
      peopleWithAccess: countDistinct(collectionGrant.userId),
      // #754: a Collection two agents brought to one Room is in one Room.
      roomCount: countDistinct(roomCollection.roomId),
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

/**
 * #316: what a removal takes out of the Collections: a whole data source (a Connection), or one node of it (a file).
 * A Collection is fed by a node when it chose that node or the whole data source.
 */
export type RemovedSource = { dataSourceId: string; nodeId?: string };

const choosesFrom = (source: RemovedSource) =>
  and(
    eq(collectionItem.dataSourceId, source.dataSourceId),
    source.nodeId === undefined
      ? undefined
      : sql`(${collectionItem.nodeId} is null or ${collectionItem.nodeId} = ${source.nodeId})`,
  );

/**
 * #316: the active Collections of the workspace fed by `source`, locked in the order of their ids: a link to a Room
 * holds the Collection in share mode (ADR-0047), so a link under way finishes before the removal counts its Rooms, and
 * one that comes after waits for the removal.
 */
export async function lockCollectionsFedBy(tx: Tx, auth: AuthContext, source: RemovedSource): Promise<string[]> {
  const rows = await tx
    .select({ id: collection.id })
    .from(collection)
    .where(
      and(
        inWorkspace(collection.workspaceId, auth),
        isActive,
        sql`exists (${tx
          .select({ one: sql`1` })
          .from(collectionItem)
          .where(
            and(
              eq(collectionItem.workspaceId, collection.workspaceId),
              eq(collectionItem.collectionId, collection.id),
              isActiveItem,
              choosesFrom(source),
            ),
          )})`,
      ),
    )
    .orderBy(asc(collection.id))
    .for("update");
  return rows.map((row) => row.id);
}

/**
 * #316: marks removed the active items that chose what was removed: every item of the data source of a removed
 * Connection, or the item that chose a removed file. An item of the whole data source of the files stays when one file
 * is removed.
 */
export async function markItemsOfRemovedSource(
  tx: Tx,
  auth: AuthContext,
  source: RemovedSource,
  now: Date,
): Promise<void> {
  await tx
    .update(collectionItem)
    .set({ status: "removed", removedAt: now })
    .where(
      and(
        inWorkspace(collectionItem.workspaceId, auth),
        isActiveItem,
        eq(collectionItem.dataSourceId, source.dataSourceId),
        source.nodeId === undefined ? undefined : eq(collectionItem.nodeId, source.nodeId),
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

/**
 * #429: the active Collections that hold an active item of the data source of `connectionId`, the whole data source or
 * a node of it, once each and by name: a Connection's "Used by". A Connection without a data source yet holds nothing.
 */
export async function listCollectionsOfConnection(
  db: Db | Tx,
  auth: AuthContext,
  connectionId: string,
): Promise<Array<{ id: string; name: string }>> {
  const holds = db
    .select()
    .from(collectionItem)
    .innerJoin(
      connection,
      and(
        eq(connection.workspaceId, collectionItem.workspaceId),
        eq(connection.dataSourceId, collectionItem.dataSourceId),
      ),
    )
    .where(
      and(
        eq(collectionItem.workspaceId, collection.workspaceId),
        eq(collectionItem.collectionId, collection.id),
        eq(collectionItem.status, "active"),
        eq(connection.id, connectionId),
      ),
    );
  return db
    .select({ id: collection.id, name: collection.name })
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), eq(collection.status, "active"), exists(holds)))
    .orderBy(asc(sql`lower(${collection.name})`), asc(collection.id));
}

/** #753 (ADR-0082): the Collections of the caller's workspace among `collectionIds`, removed ones included. */
export async function findCollectionStates(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<Array<{ id: string; name: string; status: string; audience: string }>> {
  return db
    .select({ id: collection.id, name: collection.name, status: collection.status, audience: collection.audience })
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), inArray(collection.id, collectionIds)));
}

/** #753: the Collections each agent version was given, removed ones included, by version. */
export async function listVersionCollectionIds(
  db: Db | Tx,
  auth: AuthContext,
  versionIds: string[],
): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ versionId: agentVersionCollection.agentVersionId, collectionId: agentVersionCollection.collectionId })
    .from(agentVersionCollection)
    .where(
      and(
        inWorkspace(agentVersionCollection.workspaceId, auth),
        inArray(agentVersionCollection.agentVersionId, versionIds),
      ),
    )
    .orderBy(asc(agentVersionCollection.collectionId));
  const byVersion = new Map<string, string[]>();
  for (const row of rows) {
    byVersion.set(row.versionId, [...(byVersion.get(row.versionId) ?? []), row.collectionId]);
  }
  return byVersion;
}

/** #753: gives a version its Collections; a trigger refuses any later change. */
export async function insertVersionCollections(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; versionId: string; collectionIds: string[]; now: Date },
): Promise<void> {
  if (input.collectionIds.length === 0) return;
  await tx.insert(agentVersionCollection).values(
    input.collectionIds.map((collectionId) => ({
      id: uuidv7(input.now),
      workspaceId: auth.workspaceId,
      agentId: input.agentId,
      agentVersionId: input.versionId,
      collectionId,
      createdAt: input.now,
    })),
  );
}

/**
 * #754 (ADR-0082): how many active agents know the Collection now, through their current version. Called with the
 * Collection's row held for its removal: a save of an agent holds the rows of its Collections in share mode, so none
 * gives it to an agent between this count and the removal.
 */
export async function countAgentsKnowing(db: Db | Tx, auth: AuthContext, collectionId: string): Promise<number> {
  const rows = await db
    .select({ n: countDistinct(agent.id) })
    .from(agentVersionCollection)
    .innerJoin(
      agent,
      and(
        eq(agent.workspaceId, agentVersionCollection.workspaceId),
        eq(agent.currentVersionId, agentVersionCollection.agentVersionId),
      ),
    )
    .where(
      and(
        inWorkspace(agentVersionCollection.workspaceId, auth),
        eq(agentVersionCollection.collectionId, collectionId),
        eq(agent.status, "active"),
      ),
    );
  // An aggregate answers one row.
  return rows.reduce((total, row) => total + row.n, 0);
}

/**
 * #754: the Collections of the caller's workspace among `collectionIds`, removed ones included, their rows held in
 * share mode in the order of their ids until the transaction ends (ADR-0026): a removal of one waits for the save that
 * gives it to an agent, or finishes first and the save sees it removed.
 */
export async function holdCollectionStates(
  tx: Tx,
  auth: WorkspaceScope,
  collectionIds: string[],
): Promise<Array<{ id: string; name: string; status: string; audience: string }>> {
  return tx
    .select({ id: collection.id, name: collection.name, status: collection.status, audience: collection.audience })
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), inArray(collection.id, collectionIds)))
    .orderBy(asc(collection.id))
    .for("share");
}

/** #754: the Collections of the agent's current version, removed ones included, by id. */
export async function listAgentCurrentCollectionIds(
  db: Db | Tx,
  auth: AuthContext,
  agentId: string,
): Promise<string[]> {
  const rows = await db
    .select({ collectionId: agentVersionCollection.collectionId })
    .from(agentVersionCollection)
    .innerJoin(
      agent,
      and(
        eq(agent.workspaceId, agentVersionCollection.workspaceId),
        eq(agent.currentVersionId, agentVersionCollection.agentVersionId),
      ),
    )
    .where(and(inWorkspace(agentVersionCollection.workspaceId, auth), eq(agent.id, agentId)))
    .orderBy(asc(agentVersionCollection.collectionId));
  return rows.map((row) => row.collectionId);
}

/**
 * ADR-0101: the open Collections, removed ones included, which still guard historical Room knowledge. ADR-0104: the
 * audience changes only with the workspace row held exclusively, so a writer that holds it in share mode reads it stable.
 */
/** #1409: the workspace's active Company, if it has one (#946: at most one). */
export async function findCompanyCollectionId(db: Db | Tx, auth: AuthContext): Promise<string | undefined> {
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(
      and(inWorkspace(collection.workspaceId, auth), eq(collection.isCompany, true), eq(collection.status, "active")),
    );
  return row?.id;
}

export async function findOpenCollectionIds(db: Db | Tx, auth: AuthContext): Promise<string[]> {
  const rows = await db
    .select({ id: collection.id })
    .from(collection)
    .where(and(inWorkspace(collection.workspaceId, auth), eq(collection.audience, "open")));
  return rows.map((row) => row.id);
}

/** ADR-0104: the new audience of the Collection, whose row the caller holds for update. */
export async function setCollectionAudience(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  audience: "open" | "restricted",
): Promise<void> {
  await tx
    .update(collection)
    .set({ audience })
    .where(and(inWorkspace(collection.workspaceId, auth), eq(collection.id, collectionId)));
}

/**
 * ADR-0104: the active agents whose current version knows the Collection, by name: who a change of audience reaches.
 * #758: with that version, by which "Used by" decides who sees each one.
 */
export async function listAgentsKnowing(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<Array<{ id: string; name: string; versionId: string }>> {
  return db
    .selectDistinct({ id: agent.id, name: agent.name, versionId: agentVersionCollection.agentVersionId })
    .from(agentVersionCollection)
    .innerJoin(
      agent,
      and(
        eq(agent.workspaceId, agentVersionCollection.workspaceId),
        eq(agent.currentVersionId, agentVersionCollection.agentVersionId),
      ),
    )
    .where(
      and(
        inWorkspace(agentVersionCollection.workspaceId, auth),
        eq(agentVersionCollection.collectionId, collectionId),
        eq(agent.status, "active"),
      ),
    )
    .orderBy(asc(agent.name), asc(agent.id));
}
