import { and, asc, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { connector, documentUpsert, type driveNode, notionNode } from "../db/schema.ts";

// The only functions that touch `connector` and `notion_node` (#251). Each one is limited to the workspace it is given.

export type ConnectorRow = typeof connector.$inferSelect;
export type NotionNodeRow = typeof notionNode.$inferSelect;

/** A node for the sync's work list: where it is in the Core's tree. */
export type NodeToSync = { nodeId: string; kind: "page" | "database"; parents: string[] };

/**
 * Inserts the connector of a Connection unless it has one; the one that was there stays as it was. True when this
 * call inserted it.
 */
export async function insertConnectorIfMissing(db: Db, row: typeof connector.$inferInsert): Promise<boolean> {
  const inserted = await db
    .insert(connector)
    .values(row)
    // #1198: no conflict target. With one, Postgres skips only a conflict on that index, and a simultaneous insert of the
    // same connector can still fail on `connector_workspace_id_id_key`; both unique indexes say the connector exists.
    .onConflictDoNothing()
    .returning({ id: connector.id });
  return inserted.length > 0;
}

/** The connector, unless it was removed (#316): a removed one is as one that does not exist. */
export async function findConnector(db: Db | Tx, workspaceId: string, connectorId: string) {
  const [row] = await db
    .select()
    .from(connector)
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId), eq(connector.status, "active")));
  return row;
}

/**
 * #316: the Connection was removed. The connector is marked, and its sync is taken from it, so the sync under way
 * stops at its next step as one a newer selection replaced. Its lock is the one every batch and removal takes first
 * (#293). The sync it took when this call marked it (`null` when it had none); undefined when it was removed before,
 * or there is none.
 */
export async function markConnectorRemoved(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  now: Date,
): Promise<{ syncId: string | null } | undefined> {
  const active = and(
    eq(connector.workspaceId, workspaceId),
    eq(connector.id, connectorId),
    eq(connector.status, "active"),
  );
  // The row is locked before it is read: RETURNING gives the sync id after the update, which is null.
  const [row] = await tx.select({ syncId: connector.syncId }).from(connector).where(active).for("update");
  if (!row) return undefined;
  await tx.update(connector).set({ status: "removed", removedAt: now, syncId: null }).where(active);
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
      syncDelayedCode: null,
      syncDelayedSince: null,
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
 * nothing and returns undefined. A synced sync can still end in error, when one of its cycles cannot read the source
 * (#252, #254).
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
      // #317: an end, synced or in error, is no longer a delay.
      syncDelayedCode: null,
      syncDelayedSince: null,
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
 * #317: the sync `syncId`, under way or synced, is delayed by `code`, since the first delay of the run: a later one
 * changes the code and keeps when it began. Its provider and since when, or undefined when it is no longer the
 * connector's sync, or ended.
 */
export async function markSyncDelayed(
  db: Db,
  workspaceId: string,
  connectorId: string,
  delay: { syncId: string; code: string; now: Date },
): Promise<{ provider: ConnectorRow["provider"]; since: Date } | undefined> {
  const [row] = await db
    .update(connector)
    .set({
      syncDelayedCode: delay.code,
      syncDelayedSince: sql`coalesce(${connector.syncDelayedSince}, ${delay.now.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(connector.workspaceId, workspaceId),
        eq(connector.id, connectorId),
        eq(connector.syncId, delay.syncId),
        inArray(connector.syncStatus, ["syncing", "synced"]),
      ),
    )
    .returning({ provider: connector.provider, since: connector.syncDelayedSince });
  return row?.since ? { provider: row.provider, since: row.since } : undefined;
}

/**
 * #317: the sync `syncId` is no longer delayed. Its provider, the code and since when it was, or undefined when it was
 * not delayed, or is no longer the connector's sync.
 */
export async function clearSyncDelay(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<{ provider: ConnectorRow["provider"]; code: string; since: Date } | undefined> {
  const { rows } = await db.execute<{ provider: ConnectorRow["provider"]; code: string; since: Date | string }>(sql`
    with before as (
      select id, sync_delayed_code, sync_delayed_since from ${connector}
      where workspace_id = ${workspaceId} and id = ${connectorId} and sync_id = ${syncId}
        and sync_delayed_code is not null
      for update
    )
    update ${connector} as c set sync_delayed_code = null, sync_delayed_since = null
    from before
    where c.workspace_id = ${workspaceId} and c.id = before.id
    returning c.provider, before.sync_delayed_code as code, before.sync_delayed_since as since
  `);
  const row = rows[0];
  return row && { provider: row.provider, code: row.code, since: new Date(row.since) };
}

/**
 * The connector's row, locked until the transaction ends, as it stands once the transaction before it committed. #293:
 * the lock is exclusive and comes before any other row, so two writes of the same connector (a cycle and a batch, two
 * attempts of an activity) run one after the other and never lock its nodes in opposite orders; it is `NO KEY`, so the
 * work list's inserts, which check their connector's key, do not wait for it.
 */
export async function lockConnector(tx: Tx, workspaceId: string, connectorId: string) {
  const [row] = await tx
    .select()
    .from(connector)
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId), eq(connector.status, "active")))
    .for("no key update");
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
  return (await lockConnector(tx, workspaceId, connectorId))?.syncId === syncId;
}

// Rows per insert of the work list: Postgres takes at most 65,535 parameters in one statement, and a row has nine.
const NODES_PER_INSERT = 1_000;

/**
 * Puts the nodes on the work list of the sync `syncId`. A node another sync reached before is put back, with the
 * parents of this one; a node this sync already has stays as it is, so a page reached twice is read once, unless it
 * was read or taken out and now sits elsewhere: a page moved inside the selection takes the pages under it along (#252).
 * A node the sweep took out, or is taking out, is put back wherever it sits: a page that comes back to the selection
 * brings the pages under it back too (#252).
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
      setWhere: sql`${notionNode.syncId} <> ${nodes.syncId} or ${notionNode.status} in ('removing', 'removed') or (${notionNode.status} <> 'pending' and ${notionNode.parents} <> excluded.parents)`,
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

/** #252: the connector's nodes among `nodeIds`, whatever their sync or status, read 1,000 ids at a time. */
export async function nodesByNodeId(
  db: Db | Tx,
  workspaceId: string,
  connectorId: string,
  nodeIds: string[],
): Promise<NotionNodeRow[]> {
  const rows: NotionNodeRow[] = [];
  for (let start = 0; start < nodeIds.length; start += NODES_PER_INSERT) {
    rows.push(
      ...(await db
        .select()
        .from(notionNode)
        .where(
          and(
            eq(notionNode.workspaceId, workspaceId),
            eq(notionNode.connectorId, connectorId),
            inArray(notionNode.nodeId, nodeIds.slice(start, start + NODES_PER_INSERT)),
          ),
        )),
    );
  }
  return rows;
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

/**
 * The node, still pending on the work list of `syncId`, was read and its document launched on the queue as `upsertId`.
 * Unless a removal was asked or answered for it since the read began: the node stays pending, to be read after the
 * removal (#252).
 */
export async function markNodeDone(
  tx: Tx,
  workspaceId: string,
  node: { id: string; syncId: string; removedAt: Date | null },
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
  node: { id: string; syncId: string; removedAt: Date | null },
  failureCode: string,
): Promise<void> {
  await tx.update(notionNode).set({ status: "failed", failureCode }).where(pendingOn(workspaceId, node));
}

const pendingOn = (workspaceId: string, node: { id: string; syncId: string; removedAt: Date | null }) =>
  and(
    eq(notionNode.workspaceId, workspaceId),
    eq(notionNode.id, node.id),
    eq(notionNode.syncId, node.syncId),
    eq(notionNode.status, "pending"),
    sql`${notionNode.removedAt} is not distinct from ${node.removedAt?.toISOString() ?? null}::timestamptz`,
  );

/**
 * #337: the upserts of the document of the node `n`, of the connector `c`, since a removal last took it out, with `u`
 * their alias: the read of a node done stood after it, so its own upsert is one of them. A node back on the work list
 * keeps the upsert of its last read, which may be from before.
 */
const writesOfNode = (w: SQL) =>
  sql`${w}.workspace_id = n.workspace_id and ${w}.data_source_id = c.data_source_id and ${w}.document_id = n.node_id
    and (${w}.created_at > coalesce(n.removed_at, '-infinity') or (n.status = 'done' and ${w}.id = n.upsert_id))`;

/**
 * #337: joins `w`, the write the node `n` counts by: the one of highest version the Core accepted, which is what the
 * Core holds; with none accepted yet, the highest still on its way; with all of them failed, the highest that failed.
 * The node's state, its cut and its failure all come from it. The order the writes went on the queue in, and which one
 * marked the node, do not matter. The rows from before the version (#337) come after the rest, by when they were put.
 */
export const countedWrite = sql`left join lateral (
  select u.status, u.text_cut, u.failure_code from ${documentUpsert} as u
  where ${writesOfNode(sql`u`)}
  order by case u.status when 'queued' then 1 when 'failed' then 2 else 0 end, u.version desc nulls last,
    u.created_at desc, u.id desc
  limit 1
) as w on true`;

/**
 * #1350: joins `w`, the newest write of the node `n` by version, whatever became of it: the order of `countedWrite`
 * without the preference for what the Core accepted.
 */
const newestWrite = sql`left join lateral (
  select u.status, u.failure_code from ${documentUpsert} as u
  where ${writesOfNode(sql`u`)}
  order by u.version desc nulls last, u.created_at desc, u.id desc
  limit 1
) as w on true`;

/**
 * #337: the node `n` waits for a write still on its way to the Core with a higher version than any the Core accepted:
 * one that may yet change what it counts by. A lower one can only be refused as superseded.
 */
export const awaitsWrite = sql`exists (
  select 1 from ${documentUpsert} as q
  where ${writesOfNode(sql`q`)} and q.status = 'queued'
    and not exists (
      select 1 from ${documentUpsert} as a
      where ${writesOfNode(sql`a`)} and a.status in ('indexed', 'truncated') and a.version > q.version
    )
)`;

/**
 * #317: puts back on the work list of the sync `syncId` its nodes of `nodes` (Notion's or Google Drive's) read whose
 * newest write, by version, failed for one of `failureCodes`, a reason that may resolve itself (the Core down, ADR-0159
 * the plan's limit): nothing newer is on its way nor accepted. An older write the Core accepted does not hold it back
 * (#1350): it is the text the update was to replace, and it stays in the search until the update lands. How many went
 * back.
 */
export async function requeueFailedWrites(
  tx: Tx,
  nodes: typeof notionNode | typeof driveNode,
  key: { workspaceId: string; connectorId: string; syncId: string },
  failureCodes: readonly string[],
): Promise<number> {
  const codes = sql.join(
    failureCodes.map((code) => sql`${code}`),
    sql`, `,
  );
  const { rows } = await tx.execute<{ id: string }>(sql`
    update ${nodes} set status = 'pending', failure_code = null
    where workspace_id = ${key.workspaceId} and id in (
      select n.id from ${nodes} as n
      join ${connector} as c on c.workspace_id = n.workspace_id and c.id = n.connector_id
      ${newestWrite}
      where n.workspace_id = ${key.workspaceId} and n.connector_id = ${key.connectorId} and n.sync_id = ${key.syncId}
        and n.status = 'done' and w.status = 'failed' and w.failure_code in (${codes})
    )
    returning id
  `);
  return rows.length;
}

/** How many documents the sync `syncId` read are still waiting for a write that may change how they count. */
export async function countQueuedUpserts(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<number> {
  const { rows } = await db.execute<{ queued: number }>(sql`
    select count(*)::int as queued
    from ${notionNode} as n
    join ${connector} as c on c.workspace_id = n.workspace_id and c.id = n.connector_id
    where n.workspace_id = ${workspaceId} and n.connector_id = ${connectorId} and n.sync_id = ${syncId}
      and n.status = 'done' and ${awaitsWrite}
  `);
  return rows[0]?.queued ?? 0;
}

/**
 * How a connector's documents stand, by the nodes it reached and the write each one counts by (`countedWrite`): a
 * document counts once the Core accepted a write of it, and one with none accepted yet does not count. A node a cycle
 * put back on the work list (#252) counts by the writes before. One the sweep took out does not count.
 */
export async function countDocuments(
  db: Db,
  workspaceId: string,
  connectorId: string,
  options: { syncId?: string } = {},
): Promise<{ documents: number; truncated: number; failed: number }> {
  const indexed = sql`n.status in ('done', 'pending') and w.status in ('indexed', 'truncated')`;
  const { rows } = await db.execute<{ documents: number; truncated: number; failed: number }>(sql`
    select
      count(*) filter (where ${indexed})::int as documents,
      -- The rows from before #337 do not say whether the text was cut, and take the node's.
      count(*) filter (where ${indexed} and (w.status = 'truncated' or coalesce(w.text_cut, n.text_cut)))::int as truncated,
      count(*) filter (where n.status = 'failed' or (n.status = 'done' and w.status = 'failed'))::int as failed
    from ${notionNode} as n
    join ${connector} as c on c.workspace_id = n.workspace_id and c.id = n.connector_id
    ${countedWrite}
    where n.workspace_id = ${workspaceId} and n.connector_id = ${connectorId}
      ${options.syncId === undefined ? sql`` : sql`and n.sync_id = ${options.syncId}`}
  `);
  return rows[0] ?? { documents: 0, truncated: 0, failed: 0 };
}

/**
 * #298: a page of the connector's documents cut at the ceiling, counted as `countDocuments` counts them, by the row's
 * id after `after`; one more than `limit`, so the caller knows another page is left. Notion's sync skips nothing.
 */
export async function listCutNodes(
  db: Db,
  workspaceId: string,
  connectorId: string,
  page: { after: string | undefined; limit: number },
): Promise<{ id: string; nodeId: string; kind: string; parentId: string | null }[]> {
  const { rows } = await db.execute<{ id: string; nodeId: string; kind: string; parentId: string | null }>(sql`
    select n.id, n.node_id as "nodeId", n.kind, n.parents[2] as "parentId"
    from ${notionNode} as n
    join ${connector} as c on c.workspace_id = n.workspace_id and c.id = n.connector_id
    ${countedWrite}
    where n.workspace_id = ${workspaceId} and n.connector_id = ${connectorId}
      and n.status in ('done', 'pending') and w.status in ('indexed', 'truncated')
      and (w.status = 'truncated' or coalesce(w.text_cut, n.text_cut))
      ${page.after === undefined ? sql`` : sql`and n.id > ${page.after}`}
    order by n.id
    limit ${page.limit + 1}
  `);
  return rows;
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

/** #252: where a sweep stands: after the node of this depth (the length of its parents) and this id. */
export type SweepCursor = { depth: number; id: string };

/**
 * #252: the next nodes of the connector the sweep checks, the shallowest first, so a page is checked after the pages
 * above it: those the sync read or left out after a read, that went to the Core at least once and were not taken out,
 * and those whose removal did not end.
 */
export async function sweepCandidates(
  db: Db,
  workspaceId: string,
  connectorId: string,
  after: SweepCursor | null,
  limit: number,
): Promise<NotionNodeRow[]> {
  const depth = sql`cardinality(${notionNode.parents})`;
  return db
    .select()
    .from(notionNode)
    .where(
      and(
        eq(notionNode.workspaceId, workspaceId),
        eq(notionNode.connectorId, connectorId),
        inArray(notionNode.status, ["done", "failed", "removing"]),
        isNotNull(notionNode.upsertId),
        ...(after === null ? [] : [sql`(${depth}, ${notionNode.id}) > (${after.depth}, ${after.id}::uuid)`]),
      ),
    )
    .orderBy(asc(depth), asc(notionNode.id))
    .limit(limit);
}

/**
 * #252: whether a document of the data source is still on its way to the Core. Its upsert could land after a removal
 * and bring it back, so the sweep of Notion, and the removals of Drive's cycles (#254), leave it for the next pass.
 */
export async function hasQueuedUpsert(
  tx: Tx,
  workspaceId: string,
  dataSourceId: string,
  documentId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: documentUpsert.id })
    .from(documentUpsert)
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.dataSourceId, dataSourceId),
        eq(documentUpsert.documentId, documentId),
        eq(documentUpsert.status, "queued"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

// `removed_at` only moves forward, by a millisecond at least, so a read or a removal that saw it knows when it moved;
// `greatest` skips a null, so the first one is `now`.
const nextRemovedAt = (now: Date) =>
  sql`greatest(${now.toISOString()}::timestamptz, ${notionNode.removedAt} + interval '1 millisecond')`;

/**
 * #252: the sweep asks the Core to take the node out, as the removal `removalId`. Only a node read, left out after a
 * read, or whose last removal did not end changes: one a cycle put back on the work list meanwhile stays there. A
 * removal that never answered stays the node's mark, for it may still reach the Core. Returns when the removal was
 * asked, as `removed_at` holds it, or undefined when the node did not change.
 */
export async function markNodeRemoving(
  tx: Tx,
  workspaceId: string,
  nodeRowId: string,
  removal: { removalId: string; now: Date },
): Promise<Date | undefined> {
  const [row] = await tx
    .update(notionNode)
    .set({
      status: "removing",
      failureCode: null,
      removedAt: nextRemovedAt(removal.now),
      removalId: sql`coalesce(${notionNode.removalId}, ${removal.removalId}::uuid)`,
    })
    .where(
      and(
        eq(notionNode.workspaceId, workspaceId),
        eq(notionNode.id, nodeRowId),
        inArray(notionNode.status, ["done", "failed", "removing"]),
      ),
    )
    .returning({ removedAt: notionNode.removedAt });
  return row?.removedAt ?? undefined;
}

/**
 * #252: the Core answered the removal `removalId`, asked at `askedAt`, taking the document out or not. ADR-0049: any
 * answer, of this removal or an older one, puts a node that ought to be in the Core (a selection or a cycle put it
 * back, or it was read again) on the work list of the connector's sync, to be read after the removal: a read before it
 * may have reached the Core first. A node still waiting for a removal is `removed` once the Core took it out, and stays
 * `removing` otherwise, for the sweep to try again. The node no longer waits for this removal only if nothing was asked
 * or answered for it since. `removed` when the node went out, `requeued` when it went back on the work list.
 */
export async function settleRemoval(
  db: Db,
  workspaceId: string,
  connectorId: string,
  answer: { nodeRowId: string; removalId: string; askedAt: Date; taken: boolean; now: Date },
): Promise<"removed" | "requeued" | "unchanged"> {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ status: notionNode.status })
      .from(notionNode)
      .where(and(eq(notionNode.workspaceId, workspaceId), eq(notionNode.id, answer.nodeRowId)))
      .for("update");
    if (before === undefined) return "unchanged";
    const outcome =
      before.status === "removing"
        ? answer.taken
          ? "removed"
          : "unchanged"
        : before.status === "removed"
          ? "unchanged"
          : "requeued";
    const syncOf = sql`(select ${connector.syncId} from ${connector} where ${connector.workspaceId} = ${workspaceId} and ${connector.id} = ${connectorId})`;
    await tx
      .update(notionNode)
      .set({
        ...(outcome === "removed" ? { status: "removed" as const } : {}),
        ...(outcome === "requeued"
          ? { status: "pending" as const, failureCode: null, syncId: sql`coalesce(${syncOf}, ${notionNode.syncId})` }
          : {}),
        removalId: sql`case when ${notionNode.removalId} = ${answer.removalId}::uuid and ${notionNode.removedAt} = ${answer.askedAt.toISOString()}::timestamptz then null else ${notionNode.removalId} end`,
        removedAt: nextRemovedAt(answer.now),
      })
      .where(and(eq(notionNode.workspaceId, workspaceId), eq(notionNode.id, answer.nodeRowId)));
    return outcome;
  });
}
