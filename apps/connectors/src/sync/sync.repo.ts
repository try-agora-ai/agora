import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { connector, documentUpsert, notionNode } from "../db/schema.ts";

// The only functions that touch `connector` and `notion_node` (#251). Each one is limited to the workspace it is given.

export type ConnectorRow = typeof connector.$inferSelect;
export type NotionNodeRow = typeof notionNode.$inferSelect;

/** A node for the sync's work list: where it is in the Core's tree. */
export type NodeToSync = { nodeId: string; kind: "page" | "database"; parents: string[] };

/** Inserts the connector of a Connection unless it has one; the one that was there stays as it was. */
export async function insertConnectorIfMissing(db: Db, row: typeof connector.$inferInsert): Promise<void> {
  await db.insert(connector).values(row).onConflictDoNothing({ target: connector.id });
}

export async function findConnector(db: Db | Tx, workspaceId: string, connectorId: string) {
  const [row] = await db
    .select()
    .from(connector)
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)));
  return row;
}

/** The connector starts the sync `syncId` of `selection`: the sync before it, if any, stops at its next batch. */
export async function startConnectorSync(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  sync: { syncId: string; selection: string[]; now: Date },
): Promise<void> {
  await tx
    .update(connector)
    .set({
      selection: sync.selection,
      syncId: sync.syncId,
      syncStatus: "syncing",
      syncStartedAt: sync.now,
      syncFinishedAt: null,
      syncErrorCode: null,
    })
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)));
}

/**
 * The sync `syncId` ends, synced or in error, once: a second call, or one for a sync a newer one replaced, changes
 * nothing and returns undefined.
 */
export async function finishConnectorSync(
  db: Db,
  workspaceId: string,
  connectorId: string,
  end: { syncId: string; errorCode: string | null; now: Date },
): Promise<ConnectorRow | undefined> {
  const [row] = await db
    .update(connector)
    .set({
      syncStatus: end.errorCode === null ? "synced" : "error",
      syncErrorCode: end.errorCode,
      syncFinishedAt: end.now,
    })
    .where(
      and(
        eq(connector.workspaceId, workspaceId),
        eq(connector.id, connectorId),
        eq(connector.syncId, end.syncId),
        eq(connector.syncStatus, "syncing"),
      ),
    )
    .returning();
  return row;
}

/**
 * Puts the nodes on the work list of the sync `syncId`. A node another sync reached before is put back, with the
 * parents of this one; a node this sync already has stays as it is, so a page reached twice is read once.
 */
export async function queueNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: NodeToSync[] },
): Promise<void> {
  if (nodes.items.length === 0) return;
  await tx
    .insert(notionNode)
    .values(
      nodes.items.map((item) => ({
        id: nodes.ids(),
        workspaceId,
        connectorId,
        nodeId: item.nodeId,
        kind: item.kind,
        parents: item.parents,
        syncId: nodes.syncId,
        status: "pending" as const,
        createdAt: nodes.now,
      })),
    )
    .onConflictDoUpdate({
      target: [notionNode.workspaceId, notionNode.connectorId, notionNode.nodeId],
      set: {
        parents: sql`excluded.parents`,
        kind: sql`excluded.kind`,
        syncId: sql`excluded.sync_id`,
        status: "pending",
        failureCode: null,
      },
      setWhere: ne(notionNode.syncId, nodes.syncId),
    });
}

/** The next nodes the sync `syncId` has still to read, the oldest first. */
export async function pendingNodes(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
  limit: number,
): Promise<NotionNodeRow[]> {
  return db
    .select()
    .from(notionNode)
    .where(
      and(
        eq(notionNode.workspaceId, workspaceId),
        eq(notionNode.connectorId, connectorId),
        eq(notionNode.syncId, syncId),
        eq(notionNode.status, "pending"),
      ),
    )
    .orderBy(asc(notionNode.createdAt), asc(notionNode.id))
    .limit(limit);
}

/** The node was read and its document put on the queue as `upsertId`. */
export async function markNodeDone(
  tx: Tx,
  workspaceId: string,
  nodeId: string,
  done: { upsertId: string; textCut: boolean },
): Promise<void> {
  await tx
    .update(notionNode)
    .set({ status: "done", upsertId: done.upsertId, textCut: done.textCut, failureCode: null })
    .where(and(eq(notionNode.workspaceId, workspaceId), eq(notionNode.id, nodeId)));
}

/** Notion gave no object for the node: it is left out, with the reason. */
export async function markNodeFailed(db: Db, workspaceId: string, nodeId: string, failureCode: string): Promise<void> {
  await db
    .update(notionNode)
    .set({ status: "failed", failureCode })
    .where(and(eq(notionNode.workspaceId, workspaceId), eq(notionNode.id, nodeId)));
}

/** How a connector's documents stand: by the nodes it reached and how their upserts ended. */
export async function countDocuments(
  db: Db,
  workspaceId: string,
  connectorId: string,
  options: { syncId?: string } = {},
): Promise<{ documents: number; truncated: number; failed: number }> {
  const [row] = await db
    .select({
      documents: sql<number>`count(*) filter (where ${notionNode.status} = 'done')::int`,
      truncated: sql<number>`count(*) filter (where ${notionNode.status} = 'done' and (${notionNode.textCut} or ${documentUpsert.status} = 'truncated'))::int`,
      failed: sql<number>`count(*) filter (where ${notionNode.status} = 'failed' or ${documentUpsert.status} = 'failed')::int`,
    })
    .from(notionNode)
    .leftJoin(
      documentUpsert,
      and(eq(documentUpsert.workspaceId, notionNode.workspaceId), eq(documentUpsert.id, notionNode.upsertId)),
    )
    .where(
      and(
        eq(notionNode.workspaceId, workspaceId),
        eq(notionNode.connectorId, connectorId),
        ...(options.syncId === undefined ? [] : [eq(notionNode.syncId, options.syncId)]),
      ),
    );
  return row ?? { documents: 0, truncated: 0, failed: 0 };
}
