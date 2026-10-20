import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { documentUpsert, driveNode } from "../db/schema.ts";
import type { SkipReason } from "../drive/file-types.ts";

// The only functions that touch `drive_node` (#253). Each one is limited to the workspace it is given. The connector's
// own row, and the lock that holds a sync as its owner, are in sync.repo.ts, shared with Notion.

export type DriveNodeRow = typeof driveNode.$inferSelect;

/** A node for the sync's work list: where it is in the Core's tree, and the reason when the sync skips it. */
export type DriveNodeToSync = {
  nodeId: string;
  kind: DriveNodeRow["kind"];
  parents: string[];
  skipReason?: SkipReason | undefined;
};

// Rows per insert of the work list: Postgres takes at most 65,535 parameters in one statement, and a row has ten.
const NODES_PER_INSERT = 1_000;

/**
 * Puts the nodes on the work list of the sync `syncId`: pending, or skipped with the reason. A node another sync
 * reached before is put back, with the parents of this one; a node this sync already has stays as it is, so a file
 * reached twice is read once.
 */
export async function queueDriveNodes(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodes: { syncId: string; now: Date; ids: () => string; items: DriveNodeToSync[] },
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
          failureCode: null,
        },
        setWhere: ne(driveNode.syncId, nodes.syncId),
      });
  }
}

/** The selected roots `nodeIds` as an earlier sync put them on its work list, with their kind (#255). */
export async function selectedDriveRoots(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
  nodeIds: string[],
): Promise<{ nodeId: string; kind: DriveNodeRow["kind"] }[]> {
  return tx
    .select({ nodeId: driveNode.nodeId, kind: driveNode.kind })
    .from(driveNode)
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        inArray(driveNode.nodeId, nodeIds),
      ),
    );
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

const pendingOn = (workspaceId: string, node: { id: string; syncId: string }) =>
  and(
    eq(driveNode.workspaceId, workspaceId),
    eq(driveNode.id, node.id),
    eq(driveNode.syncId, node.syncId),
    eq(driveNode.status, "pending"),
  );

/** The node, still pending on the work list of `syncId`, was read and its document launched on the queue as `upsertId`. */
export async function markDriveNodeDone(
  tx: Tx,
  workspaceId: string,
  node: { id: string; syncId: string },
  done: { upsertId: string; textCut: boolean },
): Promise<void> {
  await tx
    .update(driveNode)
    .set({ status: "done", upsertId: done.upsertId, textCut: done.textCut, failureCode: null })
    .where(pendingOn(workspaceId, node));
}

/** Drive or the Core gave no text of the node, still pending on the work list of `syncId`: left out, with the reason. */
export async function markDriveNodeFailed(
  tx: Tx,
  workspaceId: string,
  node: { id: string; syncId: string },
  failureCode: string,
): Promise<void> {
  await tx.update(driveNode).set({ status: "failed", failureCode }).where(pendingOn(workspaceId, node));
}

/** The file, still pending on the work list of `syncId`, turned out to be one the sync does not read. */
export async function markDriveNodeSkipped(
  tx: Tx,
  workspaceId: string,
  node: { id: string; syncId: string },
  skipReason: SkipReason,
): Promise<void> {
  await tx.update(driveNode).set({ status: "skipped", skipReason }).where(pendingOn(workspaceId, node));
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

const indexed = and(eq(driveNode.status, "done"), inArray(documentUpsert.status, ["indexed", "truncated"]));

/**
 * How a connector's documents stand, by the nodes it reached and how their upserts ended: a document counts once the
 * Core indexed it, and one still on the queue does not count yet. The skipped files count by reason.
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
  const [row] = await db
    .select({
      documents: sql<number>`count(*) filter (where ${indexed})::int`,
      truncated: sql<number>`count(*) filter (where ${indexed} and (${driveNode.textCut} or ${documentUpsert.status} = 'truncated'))::int`,
      // A node another sync put back keeps its old upsert until this one reads it: only a done node's upsert counts.
      failed: sql<number>`count(*) filter (where ${driveNode.status} = 'failed' or (${driveNode.status} = 'done' and ${documentUpsert.status} = 'failed'))::int`,
      unsupportedType: sql<number>`count(*) filter (where ${driveNode.status} = 'skipped' and ${driveNode.skipReason} = 'unsupported_type')::int`,
      tooLarge: sql<number>`count(*) filter (where ${driveNode.status} = 'skipped' and ${driveNode.skipReason} = 'too_large')::int`,
    })
    .from(driveNode)
    .leftJoin(
      documentUpsert,
      and(eq(documentUpsert.workspaceId, driveNode.workspaceId), eq(documentUpsert.id, driveNode.upsertId)),
    )
    .where(
      and(
        eq(driveNode.workspaceId, workspaceId),
        eq(driveNode.connectorId, connectorId),
        ...(options.syncId === undefined ? [] : [eq(driveNode.syncId, options.syncId)]),
      ),
    );
  return {
    documents: row?.documents ?? 0,
    truncated: row?.truncated ?? 0,
    failed: row?.failed ?? 0,
    skipped: { unsupported_type: row?.unsupportedType ?? 0, too_large: row?.tooLarge ?? 0 },
  };
}
