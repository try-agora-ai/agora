import { and, asc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { connector, documentUpsert, driveCursor, driveNode } from "../db/schema.ts";
import type { SkipReason } from "../drive/file-types.ts";

// The only functions that touch `drive_node` (#253) and `drive_cursor` (#254). Each one is limited to the workspace it
// is given. The connector's own row, and the lock that holds a sync as its owner, are in sync.repo.ts, shared with
// Notion.

export type DriveNodeRow = typeof driveNode.$inferSelect;
export type DriveCursorRow = typeof driveCursor.$inferSelect;

/** A node for the sync's work list: where it is in the Core's tree, and the reason when the sync skips it. */
export type DriveNodeToSync = {
  nodeId: string;
  kind: DriveNodeRow["kind"];
  parents: string[];
  skipReason?: SkipReason | undefined;
  /** #298: the name of a file skipped, for the Connection's page; only with `skipReason`. */
  skippedName?: string | undefined;
};

// Rows per insert of the work list, and ids per read: Postgres takes at most 65,535 parameters in one statement, and
// a row has ten.
const NODES_PER_INSERT = 1_000;

/**
 * Puts the nodes on the work list of the sync `syncId`: pending, or skipped with the reason. A node another sync
 * reached before is put back, with the parents of this one; a node this sync already has stays as it is, so a file
 * reached twice is read once, unless it now sits elsewhere: a folder moved inside the selection takes what it holds
 * along, read or still pending (#254). A node a cycle took out, or is taking out, is put back wherever it sits: a folder that comes
 * back to the selection brings what it holds back too (#254).
 */
export async function queueDriveNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: DriveNodeToSync[] },
): Promise<void> {
  await insertDriveNodes(
    tx,
    workspaceId,
    connectorId,
    nodes,
    sql`${driveNode.syncId} <> ${nodes.syncId} or ${driveNode.status} in ('removing', 'removed') or ${driveNode.parents} <> excluded.parents`,
  );
}

/**
 * #254: puts back on the work list of the sync `syncId` the nodes a cycle found changed inside the selection, with
 * their parents now. A node already pending on this sync takes the parents of the later change and is read once; any
 * other, read, skipped, failed, taken out or of an older sync, is read again.
 */
export async function requeueDriveNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: DriveNodeToSync[] },
): Promise<void> {
  await insertDriveNodes(
    tx,
    workspaceId,
    connectorId,
    nodes,
    sql`${driveNode.syncId} <> ${nodes.syncId} or ${driveNode.status} <> 'pending' or ${driveNode.parents} <> excluded.parents`,
  );
}

async function insertDriveNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: DriveNodeToSync[] },
  setWhere: ReturnType<typeof sql>,
): Promise<void> {
  for (let start = 0; start < nodes.items.length; start += NODES_PER_INSERT) {
    const items = nodes.items.slice(start, start + NODES_PER_INSERT);
    await tx
      .insert(driveNode)
      .values(
        items.map((item) => ({
          id: nodes.ids(),
          workspaceId,
          connectorId,
          nodeId: item.nodeId,
          kind: item.kind,
          parents: item.parents,
          syncId: nodes.syncId,
          status: item.skipReason === undefined ? ("pending" as const) : ("skipped" as const),
          skipReason: item.skipReason ?? null,
          skippedName: item.skipReason === undefined ? null : (item.skippedName ?? null),
          createdAt: nodes.now,
        })),
      )
      .onConflictDoUpdate({
        target: [driveNode.workspaceId, driveNode.connectorId, driveNode.nodeId],
        set: {
          parents: sql`excluded.parents`,
          kind: sql`excluded.kind`,
          syncId: sql`excluded.sync_id`,
          status: sql`excluded.status`,
          skipReason: sql`excluded.skip_reason`,
          skippedName: sql`excluded.skipped_name`,
          failureCode: null,
        },
        setWhere,
      });
  }
}

/** #254: the connector's nodes among `nodeIds`, whatever their sync or status, read 1,000 ids at a time. */
export async function driveNodesByNodeId(
  db: Db | Tx,
  workspaceId: string,
  connectorId: string,
  nodeIds: string[],
): Promise<DriveNodeRow[]> {
  const rows: DriveNodeRow[] = [];
  for (let start = 0; start < nodeIds.length; start += NODES_PER_INSERT) {
    rows.push(
      ...(await db
        .select()
        .from(driveNode)
        .where(
          and(
            eq(driveNode.workspaceId, workspaceId),
            eq(driveNode.connectorId, connectorId),
            inArray(driveNode.nodeId, nodeIds.slice(start, start + NODES_PER_INSERT)),
          ),
        )),
    );
  }
  return rows;
}

/** The next nodes the sync `syncId` has still to read, the oldest first. */
export async function pendingDriveNodes(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
  limit: number,
): Promise<DriveNodeRow[]> {
  return db
    .select()
    .from(driveNode)
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        eq(driveNode.syncId, syncId),
        eq(driveNode.status, "pending"),
      ),
    )
    .orderBy(asc(driveNode.createdAt), asc(driveNode.id))
    .limit(limit);
}

/** The node as a read of it began: which sync's, where in the tree, and when a removal of it was last asked. */
type NodeRead = { id: string; syncId: string; parents: string[]; removedAt: Date | null };

/**
 * Still pending on the work list of `syncId`, with the parents the read began with, and with nothing asked or answered
 * of a removal of it since (#254): a read that began before a removal, or before a later change moved the file, does
 * not stand for the read after it.
 */
const pendingOn = (workspaceId: string, node: NodeRead) =>
  and(
    eq(driveNode.workspaceId, workspaceId),
    eq(driveNode.id, node.id),
    eq(driveNode.syncId, node.syncId),
    eq(driveNode.status, "pending"),
    eq(driveNode.parents, node.parents),
    sql`${driveNode.removedAt} is not distinct from ${node.removedAt?.toISOString() ?? null}::timestamptz`,
  );

/**
 * The node, still pending on the work list of `syncId`, was read and its document launched on the queue as `upsertId`,
 * at Drive's version `modifiedTime`. False when the read no longer stands for the node, which stays pending.
 */
export async function markDriveNodeDone(
  tx: Tx,
  workspaceId: string,
  node: NodeRead,
  done: { upsertId: string; textCut: boolean; modifiedTime: Date | null },
): Promise<boolean> {
  const rows = await tx
    .update(driveNode)
    .set({
      status: "done",
      upsertId: done.upsertId,
      textCut: done.textCut,
      failureCode: null,
      modifiedTime: done.modifiedTime,
    })
    .where(pendingOn(workspaceId, node))
    .returning({ id: driveNode.id });
  return rows.length > 0;
}

/** Drive or the Core gave no text of the node, still pending on the work list of `syncId`: left out, with the reason. */
export async function markDriveNodeFailed(
  tx: Tx,
  workspaceId: string,
  node: NodeRead,
  failureCode: string,
): Promise<void> {
  await tx.update(driveNode).set({ status: "failed", failureCode }).where(pendingOn(workspaceId, node));
}

/** The file, still pending on the work list of `syncId`, turned out to be one the sync does not read. */
export async function markDriveNodeSkipped(
  tx: Tx,
  workspaceId: string,
  node: NodeRead,
  skip: { reason: SkipReason; name: string; modifiedTime: Date | null },
): Promise<void> {
  await tx
    .update(driveNode)
    .set({ status: "skipped", skipReason: skip.reason, skippedName: skip.name, modifiedTime: skip.modifiedTime })
    .where(pendingOn(workspaceId, node));
}

// `removed_at` only moves forward, by a millisecond at least, so a read or a removal that saw it knows when it moved;
// `greatest` skips a null, so the first one is `now`.
const nextRemovedAt = (now: Date) =>
  sql`greatest(${now.toISOString()}::timestamptz, ${driveNode.removedAt} + interval '1 millisecond')`;

/**
 * #254: the nodes `nodeIds` leave the Core, and so does everything under them: a folder deleted, in the trash or moved
 * out of the selection takes what it holds with it, of which Drive's changes say nothing. A node taken out already, or
 * being taken out, stays as it is. Returns how many nodes it marked.
 */
export async function markDriveNodesRemoving(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  removal: { nodeIds: string[]; now: Date },
): Promise<number> {
  if (removal.nodeIds.length === 0) return 0;
  const ids = sql`array[${sql.join(
    removal.nodeIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[]`;
  const rows = await tx
    .update(driveNode)
    .set({
      status: "removing",
      failureCode: null,
      skipReason: null,
      skippedName: null,
      removedAt: nextRemovedAt(removal.now),
    })
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        sql`${driveNode.status} not in ('removing', 'removed')`,
        sql`(${driveNode.nodeId} = any(${ids}) or ${driveNode.parents} && ${ids})`,
      ),
    )
    .returning({ id: driveNode.id });
  return rows.length;
}

/**
 * #254: once a load of the sync `syncId` reached all it reaches, the connector's nodes it did not reach leave the Core:
 * those of a root the Owner no longer selects, and those a full read after a lost cursor did not find. Returns how many
 * nodes it marked.
 */
export async function markUnreachedDriveNodesRemoving(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  sync: { syncId: string; now: Date },
): Promise<number> {
  const rows = await tx
    .update(driveNode)
    .set({
      status: "removing",
      failureCode: null,
      skipReason: null,
      skippedName: null,
      removedAt: nextRemovedAt(sync.now),
    })
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        sql`${driveNode.syncId} <> ${sync.syncId}`,
        sql`${driveNode.status} not in ('removing', 'removed')`,
      ),
    )
    .returning({ id: driveNode.id });
  return rows.length;
}

/**
 * #254: the nodes still waiting to leave the Core, after the row `after`, by id: a batch of removals goes on from where
 * the last one stopped, and one left for later (its document still on the queue) is not taken again in the same pass.
 */
export async function removingDriveNodes(
  db: Db,
  workspaceId: string,
  connectorId: string,
  after: string | null,
  limit: number,
): Promise<DriveNodeRow[]> {
  return db
    .select()
    .from(driveNode)
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        eq(driveNode.status, "removing"),
        ...(after === null ? [] : [gt(driveNode.id, after)]),
      ),
    )
    .orderBy(asc(driveNode.id))
    .limit(limit);
}

/**
 * #254: the Core is about to be asked to take the node out, as the removal `removalId`. Only a node still waiting for
 * its removal changes. A removal that never answered stays the node's mark, for it may still reach the Core. Returns
 * when the removal was asked, as `removed_at` holds it, or undefined when the node no longer waits to leave.
 */
export async function askDriveRemoval(
  tx: Tx,
  workspaceId: string,
  nodeRowId: string,
  removal: { removalId: string; now: Date },
): Promise<Date | undefined> {
  const [row] = await tx
    .update(driveNode)
    .set({
      removedAt: nextRemovedAt(removal.now),
      removalId: sql`coalesce(${driveNode.removalId}, ${removal.removalId}::uuid)`,
    })
    .where(and(eq(driveNode.workspaceId, workspaceId), eq(driveNode.id, nodeRowId), eq(driveNode.status, "removing")))
    .returning({ removedAt: driveNode.removedAt });
  return row?.removedAt ?? undefined;
}

/**
 * #254: the Core answered the removal `removalId`, asked at `askedAt`, taking the document out or not. As ADR-0049 of
 * #252 (PR #287): any answer, of this removal or an older one, puts a node that ought to be in the Core by then (a
 * selection or a cycle put it back, or it was read again) on the work list of the connector's sync, to be read after
 * the removal, for a read before it may have reached the Core first. A node still waiting for a removal is `removed`
 * once the Core took it out, and stays `removing` otherwise, for the next pass to try again. The node no longer waits
 * for this removal only if nothing was asked or answered for it since. `removed` when the node went out, `requeued`
 * when it went back on the work list.
 */
export async function settleDriveRemoval(
  db: Db,
  workspaceId: string,
  connectorId: string,
  answer: { nodeRowId: string; removalId: string; askedAt: Date; taken: boolean; now: Date },
): Promise<"removed" | "requeued" | "unchanged"> {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ status: driveNode.status })
      .from(driveNode)
      .where(and(eq(driveNode.workspaceId, workspaceId), eq(driveNode.id, answer.nodeRowId)))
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
      .update(driveNode)
      .set({
        ...(outcome === "removed" ? { status: "removed" as const } : {}),
        ...(outcome === "requeued"
          ? {
              status: "pending" as const,
              failureCode: null,
              skipReason: null,
              skippedName: null,
              syncId: sql`coalesce(${syncOf}, ${driveNode.syncId})`,
            }
          : {}),
        removalId: sql`case when ${driveNode.removalId} = ${answer.removalId}::uuid and ${driveNode.removedAt} = ${answer.askedAt.toISOString()}::timestamptz then null else ${driveNode.removalId} end`,
        removedAt: nextRemovedAt(answer.now),
      })
      .where(and(eq(driveNode.workspaceId, workspaceId), eq(driveNode.id, answer.nodeRowId)));
    return outcome;
  });
}

/**
 * #254: puts back on the work list of the sync `syncId` the nodes in place whose removal never answered: it may still
 * reach the Core after their read, so each cycle reads them again while the mark is there (ADR-0049 of #252).
 */
export async function requeueMarkedDriveNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<number> {
  const rows = await tx
    .update(driveNode)
    .set({ status: "pending", syncId, failureCode: null, skipReason: null, skippedName: null })
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        isNotNull(driveNode.removalId),
        inArray(driveNode.status, ["done", "failed", "skipped"]),
      ),
    )
    .returning({ id: driveNode.id });
  return rows.length;
}

/** How many documents the sync `syncId` put on the queue are still on their way to the Core. */
export async function countQueuedDriveUpserts(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<number> {
  const [row] = await db
    .select({ queued: sql<number>`count(*)::int` })
    .from(driveNode)
    .innerJoin(
      documentUpsert,
      and(eq(documentUpsert.workspaceId, driveNode.workspaceId), eq(documentUpsert.id, driveNode.upsertId)),
    )
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        eq(driveNode.syncId, syncId),
        eq(driveNode.status, "done"),
        eq(documentUpsert.status, "queued"),
      ),
    );
  return row?.queued ?? 0;
}

/**
 * How a connector's documents stand, by the nodes it reached and how their upserts ended: a document counts once the
 * Core indexed it, and one on the queue for the first time does not count yet. A node counts by its own upsert once
 * that ended; while that is on the queue, or a cycle put the node back on the work list (#254), it counts by the
 * version the Core has, its last upsert that ended since a cycle last took it out. One taken out does not count. The
 * skipped files count by reason.
 */
export async function countDriveDocuments(
  db: Db,
  workspaceId: string,
  connectorId: string,
  options: { syncId?: string } = {},
): Promise<{
  documents: number;
  truncated: number;
  failed: number;
  skipped: Record<SkipReason, number>;
}> {
  const held = sql`case when n.status = 'done' and own.status <> 'queued' then own.status else last.status end`;
  const indexed = sql`n.status in ('done', 'pending') and ${held} in ('indexed', 'truncated')`;
  const { rows } = await db.execute<{
    documents: number;
    truncated: number;
    failed: number;
    unsupported_type: number;
    too_large: number;
  }>(sql`
    select
      count(*) filter (where ${indexed})::int as documents,
      count(*) filter (where ${indexed} and (n.text_cut or ${held} = 'truncated'))::int as truncated,
      count(*) filter (where n.status = 'failed' or (n.status = 'done' and own.status = 'failed'))::int as failed,
      count(*) filter (where n.status = 'skipped' and n.skip_reason = 'unsupported_type')::int as unsupported_type,
      count(*) filter (where n.status = 'skipped' and n.skip_reason = 'too_large')::int as too_large
    from ${driveNode} as n
    join ${connector} as c on c.workspace_id = n.workspace_id and c.id = n.connector_id
    left join ${documentUpsert} as own on own.workspace_id = n.workspace_id and own.id = n.upsert_id
    left join lateral (
      select u.status from ${documentUpsert} as u
      where u.workspace_id = n.workspace_id and u.data_source_id = c.data_source_id and u.document_id = n.node_id
        and u.status <> 'queued' and u.created_at > coalesce(n.removed_at, '-infinity')
      order by u.created_at desc, u.id desc
      limit 1
    ) as last on true
    where n.workspace_id = ${workspaceId} and n.connector_id = ${connectorId}
      ${options.syncId === undefined ? sql`` : sql`and n.sync_id = ${options.syncId}`}
  `);
  const row = rows[0];
  return {
    documents: row?.documents ?? 0,
    truncated: row?.truncated ?? 0,
    failed: row?.failed ?? 0,
    skipped: { unsupported_type: row?.unsupported_type ?? 0, too_large: row?.too_large ?? 0 },
  };
}

/** #298: a document of a connector's page: cut at the ceiling of text, or a file its sync skipped. */
export type ListedNode = {
  id: string;
  nodeId: string;
  kind: string;
  parentId: string | null;
  name: string | null;
  reason: "cut" | SkipReason;
};

/**
 * #298: a page of the connector's documents cut at the ceiling, counted as `countDriveDocuments` counts them, or of the
 * files its sync skipped, by the row's id after `after`; one more than `limit`, so the caller knows another page is left.
 */
export async function listDriveNodes(
  db: Db,
  workspaceId: string,
  connectorId: string,
  page: { list: "cut" | "skipped"; after: string | undefined; limit: number },
): Promise<ListedNode[]> {
  const held = sql`case when n.status = 'done' and own.status <> 'queued' then own.status else last.status end`;
  const listed =
    page.list === "skipped"
      ? sql`n.status = 'skipped'`
      : sql`n.status in ('done', 'pending') and ${held} in ('indexed', 'truncated') and (n.text_cut or ${held} = 'truncated')`;
  const { rows } = await db.execute<ListedNode>(sql`
    select n.id, n.node_id as "nodeId", n.kind, n.parents[2] as "parentId",
      case when n.status = 'skipped' then n.skipped_name end as name,
      case when n.status = 'skipped' then n.skip_reason else 'cut' end as reason
    from ${driveNode} as n
    join ${connector} as c on c.workspace_id = n.workspace_id and c.id = n.connector_id
    left join ${documentUpsert} as own on own.workspace_id = n.workspace_id and own.id = n.upsert_id
    left join lateral (
      select u.status from ${documentUpsert} as u
      where u.workspace_id = n.workspace_id and u.data_source_id = c.data_source_id and u.document_id = n.node_id
        and u.status <> 'queued' and u.created_at > coalesce(n.removed_at, '-infinity')
      order by u.created_at desc, u.id desc
      limit 1
    ) as last on true
    where n.workspace_id = ${workspaceId} and n.connector_id = ${connectorId} and ${listed}
      ${page.after === undefined ? sql`` : sql`and n.id > ${page.after}`}
    order by n.id
    limit ${page.limit + 1}
  `);
  return rows;
}

/**
 * #254: the sync `syncId` takes the connector's cursors in Drive's changes, the ones of an older sync replaced: one for
 * the account's own changes (`driveId` null) and one for each shared drive.
 */
export async function replaceDriveCursors(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  cursors: { syncId: string; now: Date; ids: () => string; items: { driveId: string | null; pageToken: string }[] },
): Promise<void> {
  await tx
    .delete(driveCursor)
    .where(and(eq(driveCursor.workspaceId, workspaceId), eq(driveCursor.connectorId, connectorId)));
  if (cursors.items.length === 0) return;
  await tx.insert(driveCursor).values(
    cursors.items.map((item) => ({
      id: cursors.ids(),
      workspaceId,
      connectorId,
      syncId: cursors.syncId,
      driveId: item.driveId,
      pageToken: item.pageToken,
      createdAt: cursors.now,
    })),
  );
}

/** #254: the cursors of the sync `syncId`, by id: the order a cycle reads them in. */
export async function driveCursorsOf(
  db: Db,
  workspaceId: string,
  connectorId: string,
  syncId: string,
): Promise<DriveCursorRow[]> {
  return db
    .select()
    .from(driveCursor)
    .where(
      and(
        eq(driveCursor.workspaceId, workspaceId),
        eq(driveCursor.connectorId, connectorId),
        eq(driveCursor.syncId, syncId),
      ),
    )
    .orderBy(asc(driveCursor.id));
}

/**
 * #254: the cursor moves from the page token `from` to `to`; `readAt`, when it was read to its end. Only if it still
 * is at `from`: of two attempts of a cycle at the same time, one moves it and writes what the page changed, and the
 * other writes nothing. Returns whether it moved.
 */
export async function advanceDriveCursor(
  tx: Tx,
  workspaceId: string,
  cursorId: string,
  move: { from: string; to: string; readAt?: Date | undefined },
): Promise<boolean> {
  const rows = await tx
    .update(driveCursor)
    .set({ pageToken: move.to, ...(move.readAt === undefined ? {} : { readAt: move.readAt }) })
    .where(
      and(eq(driveCursor.workspaceId, workspaceId), eq(driveCursor.id, cursorId), eq(driveCursor.pageToken, move.from)),
    )
    .returning({ id: driveCursor.id });
  return rows.length > 0;
}
