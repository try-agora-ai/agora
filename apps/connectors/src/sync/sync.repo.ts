import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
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
      // #252: the first cycle reads what was edited since the selection; what the load read before an edit is read again.
      changesSince: sync.now,
    })
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)));
}

/**
 * #252: the cycle of the sync `syncId` looked at Notion from `since`: the next one goes on from there. Never back, so a
 * cycle retried after a later one did does not read the same edits again for nothing.
 */
export async function advanceChangesSince(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  since: Date,
): Promise<void> {
  await tx
    .update(connector)
    .set({ changesSince: sql`greatest(${connector.changesSince}, ${since.toISOString()}::timestamptz)` })
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)));
}

/**
 * The sync `syncId` ends, synced or in error, once: a second call, or one for a sync a newer one replaced, changes
 * nothing and returns undefined. A synced sync can still end in error, when one of its cycles cannot read Notion (#252).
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
        end.errorCode === null
          ? eq(connector.syncStatus, "syncing")
          : inArray(connector.syncStatus, ["syncing", "synced"]),
      ),
    )
    .returning();
  return row;
}

/**
 * Whether `syncId` is still the connector's sync, holding that until the transaction ends: a newer selection, which
 * writes the connector's row, waits for the transaction, and a batch of a sync it replaced writes nothing.
 */
export async function lockSyncOwner(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: connector.id })
    .from(connector)
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId), eq(connector.syncId, syncId)))
    .for("share");
  return rows.length > 0;
}

// Rows per insert of the work list: Postgres takes at most 65,535 parameters in one statement, and a row has nine.
const NODES_PER_INSERT = 1_000;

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
  for (let start = 0; start < nodes.items.length; start += NODES_PER_INSERT) {
    await insertNodes(tx, workspaceId, connectorId, {
      ...nodes,
      items: nodes.items.slice(start, start + NODES_PER_INSERT),
    });
  }
}

async function insertNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: NodeToSync[] },
): Promise<void> {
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

/**
 * #252: puts back on the work list of the sync `syncId` nodes a cycle found edited, or under a new place, with their
 * parents now. A node already pending on this sync stays as it is; any other, read, failed, removed or of an older
 * sync, is read again.
 */
export async function requeueNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: NodeToSync[] },
): Promise<void> {
  for (let start = 0; start < nodes.items.length; start += NODES_PER_INSERT) {
    await tx
      .insert(notionNode)
      .values(
        nodes.items.slice(start, start + NODES_PER_INSERT).map((item) => ({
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
        setWhere: sql`${notionNode.syncId} <> ${nodes.syncId} or ${notionNode.status} <> 'pending'`,
      });
  }
}

/** #252: the connector's nodes among `nodeIds`, whatever their sync or status. */
export async function nodesByNodeId(
  db: Db | Tx,
  workspaceId: string,
  connectorId: string,
  nodeIds: string[],
): Promise<NotionNodeRow[]> {
  if (nodeIds.length === 0) return [];
  return db
    .select()
    .from(notionNode)
    .where(
      and(
        eq(notionNode.workspaceId, workspaceId),
        eq(notionNode.connectorId, connectorId),
        inArray(notionNode.nodeId, nodeIds),
      ),
    );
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

/** The node, still pending on the work list of `syncId`, was read and its document launched on the queue as `upsertId`. */
export async function markNodeDone(
  tx: Tx,
  workspaceId: string,
  node: { id: string; syncId: string },
  done: { upsertId: string; textCut: boolean; readAt: Date },
): Promise<void> {
  await tx
    .update(notionNode)
    .set({ status: "done", upsertId: done.upsertId, textCut: done.textCut, failureCode: null, readAt: done.readAt })
    .where(pendingOn(workspaceId, node));
}

/** Notion gave no object for the node, still pending on the work list of `syncId`: it is left out, with the reason. */
export async function markNodeFailed(
  tx: Tx,
  workspaceId: string,
  node: { id: string; syncId: string },
  failureCode: string,
): Promise<void> {
  await tx.update(notionNode).set({ status: "failed", failureCode }).where(pendingOn(workspaceId, node));
}

const pendingOn = (workspaceId: string, node: { id: string; syncId: string }) =>
  and(
    eq(notionNode.workspaceId, workspaceId),
    eq(notionNode.id, node.id),
    eq(notionNode.syncId, node.syncId),
    eq(notionNode.status, "pending"),
  );

/** How many documents the sync `syncId` put on the queue are still on their way to the Core. */
export async function countQueuedUpserts(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<number> {
  const [row] = await db
    .select({ queued: sql<number>`count(*)::int` })
    .from(notionNode)
    .innerJoin(
      documentUpsert,
      and(eq(documentUpsert.workspaceId, notionNode.workspaceId), eq(documentUpsert.id, notionNode.upsertId)),
    )
    .where(
      and(
        eq(notionNode.workspaceId, workspaceId),
        eq(notionNode.connectorId, connectorId),
        eq(notionNode.syncId, syncId),
        eq(notionNode.status, "done"),
        eq(documentUpsert.status, "queued"),
      ),
    );
  return row?.queued ?? 0;
}

const indexed = and(eq(notionNode.status, "done"), inArray(documentUpsert.status, ["indexed", "truncated"]));

/**
 * How a connector's documents stand, by the nodes it reached and how their upserts ended: a document counts once the
 * Core indexed it, and one still on the queue does not count yet.
 */
export async function countDocuments(
  db: Db,
  workspaceId: string,
  connectorId: string,
  options: { syncId?: string } = {},
): Promise<{ documents: number; truncated: number; failed: number }> {
  const [row] = await db
    .select({
      documents: sql<number>`count(*) filter (where ${indexed})::int`,
      truncated: sql<number>`count(*) filter (where ${indexed} and (${notionNode.textCut} or ${documentUpsert.status} = 'truncated'))::int`,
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

/**
 * #252: the documents of the data source put on the queue from `since` on, split by whether one of them had been on it
 * before: new ones and edited ones, for the cycle's log.
 */
export async function countCycleUpserts(
  db: Db,
  workspaceId: string,
  dataSourceId: string,
  since: Date,
): Promise<{ created: number; edited: number }> {
  const earlier = sql`exists (
    select 1 from ${documentUpsert} as before
    where before.workspace_id = queued.workspace_id and before.data_source_id = queued.data_source_id
      and before.document_id = queued.document_id and before.created_at < ${since.toISOString()}::timestamptz
  )`;
  const { rows } = await db.execute<{ created: number; edited: number }>(sql`
    select count(*) filter (where not ${earlier})::int as created, count(*) filter (where ${earlier})::int as edited
    from (
      select distinct workspace_id, data_source_id, document_id from ${documentUpsert}
      where workspace_id = ${workspaceId} and data_source_id = ${dataSourceId}
        and created_at >= ${since.toISOString()}::timestamptz
    ) as queued
  `);
  return rows[0] ?? { created: 0, edited: 0 };
}
