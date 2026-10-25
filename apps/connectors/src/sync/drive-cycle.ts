import { uuidv7 } from "@agora/domain/ids";
import { driveNode } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { driveItemOf } from "../drive/file-types.ts";
import { driveNodeId, versionOf } from "../drive/read.ts";
import { childParents } from "../notion/parents.ts";
import { type DriveApi, DriveApiError, type DriveChange, type DriveFile } from "../ports/drive-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { FAILED_FOR_NOW } from "../upserts/upserts.ts";
import { pausedFor } from "./connection-state.ts";
import {
  advanceDriveCursor,
  type DriveNodeRow,
  type DriveNodeToSync,
  driveCursorsOf,
  driveNodesByNodeId,
  markDriveNodesRemoving,
  requeueDriveNodes,
  requeueMarkedDriveNodes,
} from "./drive.repo.ts";
import { asOwner, driveFor, driveInterruption, ownedConnector, type Step, syncLogFields } from "./drive-sync.ts";
import { type ConnectorRow, requeueFailedWrites } from "./sync.repo.ts";
import { ConnectorMoved, syncRead } from "./watched-api.ts";

// #254: the incremental cycle of a synced Google Drive connector, by Drive's changes (`changes.list`), as Dust's
// connector does (temporal/activities/incremental_sync.ts, commit 8320e01b96ba8533f2771360004e50733a2682db; the code here
// is ours). Each cycle reads every cursor of the sync (drive-cursors.ts) to its end, page after page, and sorts each
// change: a file or a folder inside the selection (under a folder the sync reached and did not take out, or a selected
// root) goes back on the work list, with its parents now; one deleted, in the trash or moved out leaves the Core, with
// what a folder holds (drive-removals.ts). The sync's batches read the work list as they read the initial load. Every
// write holds the sync as the connector's: a sync a newer selection replaced finds nothing to do.

/**
 * A cycle begins: the nodes in place whose removal never answered go back on the work list, for that removal may still
 * reach the Core after their read (ADR-0049 of #252). The cycle's lag, the time since the last one read its cursors (or,
 * for the first, since the sync took them), is recorded. `superseded` once a newer selection took the connector.
 */
export async function beginDriveCycle(
  deps: Pick<Deps, "db" | "clock" | "recordDriveCycleLag">,
  input: SyncWorkflowInput,
): Promise<"superseded" | { startedAtMs: number }> {
  const row = await ownedConnector(deps, input);
  if (!row) return "superseded";
  const startedAt = deps.clock.now();
  const owned = await asOwner(deps, input, async (tx) => {
    await requeueMarkedDriveNodes(tx, row.workspaceId, row.id, input.syncId);
    // #317: a file whose upsert failed with the Core down is read again, as one edited.
    await requeueFailedWrites(tx, driveNode, input, FAILED_FOR_NOW);
  });
  if (!owned) return "superseded";
  const cursors = await driveCursorsOf(deps.db, row.workspaceId, row.id, input.syncId);
  // A cursor no cycle read yet is behind since the sync took it, before its initial load.
  const lastRead = Math.min(...cursors.map((cursor) => (cursor.readAt ?? cursor.createdAt).getTime()));
  if (Number.isFinite(lastRead)) deps.recordDriveCycleLag(startedAt.getTime() - lastRead);
  return { startedAtMs: startedAt.getTime() };
}

/** What a page of changes did: the entries read, the nodes it put back on the work list, the nodes it took out. */
type PageCounts = { changes: number; queued: number; removing: number };

/**
 * Where a change leaves its file: back on the work list with its parents now, out of the Core, or neither (a file
 * the selection never had and still does not, or one the sync already has as Drive has it now).
 */
function sortChanges(
  row: ConnectorRow,
  changes: DriveChange[],
  known: Map<string, DriveNodeRow>,
): { requeue: DriveNodeToSync[]; remove: string[] } {
  const selected = new Set(row.selection);
  // Drive's list may carry several entries of one file: the last one says how it is now.
  const latest = new Map<string, DriveChange>();
  for (const change of changes) {
    latest.delete(change.fileId);
    latest.set(change.fileId, change);
  }
  // The folders this page puts on the work list: what they hold is inside the selection too.
  const placed = new Map<string, string[]>();
  const inPlace = (node: DriveNodeRow | undefined): string[] | undefined =>
    node !== undefined &&
    node.kind !== "file" &&
    (node.status === "pending" || node.status === "done") &&
    selected.has(node.parents.at(-1) ?? "")
      ? node.parents
      : undefined;
  const placeOf = (file: DriveFile, nodeId: string): string[] | undefined => {
    // A selected root stays the root of its tree wherever the Owner moves it.
    if (selected.has(nodeId)) return [nodeId];
    const parentId = file.parents?.[0];
    if (parentId === undefined) return undefined;
    const parent = placed.get(driveNodeId(parentId)) ?? inPlace(known.get(driveNodeId(parentId)));
    // Past the Core's limit of parents the sync does not go down, as in the load.
    return parent === undefined ? undefined : childParents(nodeId, parent);
  };
  const requeue: DriveNodeToSync[] = [];
  const remove: string[] = [];
  for (const change of latest.values()) {
    const nodeId = driveNodeId(change.fileId);
    const own = known.get(nodeId);
    const file = change.removed ? undefined : change.file;
    const parents = file === undefined || file.trashed ? undefined : placeOf(file, nodeId);
    if (file === undefined || parents === undefined) {
      if (own !== undefined && own.status !== "removing" && own.status !== "removed") remove.push(nodeId);
      continue;
    }
    const item = driveItemOf(file);
    const kind = "kind" in item && item.kind === "folder" ? ("folder" as const) : ("file" as const);
    if (kind === "folder") placed.set(nodeId, parents);
    const sameVersion =
      own?.modifiedTime != null && versionOf(file.modifiedTime)?.getTime() === own.modifiedTime.getTime();
    const samePlace = own?.parents.join("/") === parents.join("/");
    const settled = own?.status === "done" || own?.status === "skipped";
    if (own?.syncId === row.syncId && settled && sameVersion && samePlace) continue;
    requeue.push({ nodeId, kind, parents });
  }
  return { requeue, remove };
}

/**
 * One page of the cycle's changes, of the first cursor after `after`, by id: the workflow keeps which cursors the cycle
 * read to its end. What changed inside the selection goes back on the work list, what left it starts to leave the
 * Core, and the cursor moves past the page, in one transaction that holds the sync as the connector's; of two attempts
 * at the same page, the one that comes second writes nothing. The page's counts, with the cursor and whether this page
 * was its last; `done` once no cursor is left; `lost` when Drive no longer takes a cursor, which starts the sync again;
 * `superseded` once a newer selection took the connector; `paused` while the connector needs reconnecting (#255), with
 * the cursor where it was, so the reconnected cycle reads from it again; the wait Google asked for when it still rate
 * limits.
 */
export async function findDriveChanges(
  deps: Pick<Deps, "db" | "clock" | "vault" | "drive" | "logger">,
  input: SyncWorkflowInput & { after: string | null },
): Promise<
  Step<
    "done" | "lost" | "superseded" | "paused" | { waitMs: number } | (PageCounts & { cursorId: string; ended: boolean })
  >
> {
  const row = await ownedConnector(deps, input);
  if (!row) return { ok: true, value: "superseded" };
  const cursors = await driveCursorsOf(deps.db, row.workspaceId, row.id, input.syncId);
  // Without a cursor, nothing says what changed since the load: as one Drive no longer takes.
  if (cursors.length === 0) return { ok: true, value: "lost" };
  const cursor = cursors.find((each) => input.after === null || each.id > input.after);
  if (cursor === undefined) return { ok: true, value: "done" };
  // #255: until an Owner reconnects, the cycle neither asks the vault again nor moves a cursor.
  if (row.connectionState === "needs_reconnecting") return { ok: true, value: "paused" };
  const drive = await driveFor(deps, row, syncRead(input));
  if (!drive.ok) {
    if (drive.error.code !== "credential_invalid") return drive;
    return { ok: true, value: await pausedFor(deps, row, "credential_invalid") };
  }
  let page: Awaited<ReturnType<DriveApi["changes"]>>;
  try {
    page = await drive.value.changes(cursor.pageToken, cursor.driveId ?? undefined);
  } catch (error) {
    if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
    if (!(error instanceof DriveApiError)) throw error;
    if (error.code === "cursor_invalid") return { ok: true, value: "lost" };
    if (error.code === "unauthorized") return { ok: true, value: await pausedFor(deps, row, "provider_unauthorized") };
    return driveInterruption(error);
  }
  const ids = page.changes.flatMap((change) => {
    const parentId = change.file?.parents?.[0];
    return [driveNodeId(change.fileId), ...(parentId === undefined ? [] : [driveNodeId(parentId)])];
  });
  const known = new Map(
    (await driveNodesByNodeId(deps.db, row.workspaceId, row.id, [...new Set(ids)])).map((node) => [node.nodeId, node]),
  );
  const sorted = sortChanges(row, page.changes, known);
  const now = deps.clock.now();
  let removing = 0;
  let moved = false;
  const owned = await asOwner(deps, input, async (tx) => {
    moved = await advanceDriveCursor(tx, row.workspaceId, cursor.id, {
      from: cursor.pageToken,
      to: page.nextPageToken ?? page.newStartPageToken,
      readAt: page.newStartPageToken === undefined ? undefined : now,
    });
    if (!moved) return;
    await requeueDriveNodes(tx, row.workspaceId, row.id, {
      syncId: input.syncId,
      now,
      ids: () => uuidv7(now),
      items: sorted.requeue,
    });
    // After the requeue: a file this page changed inside a folder it also takes out leaves with the folder.
    removing = await markDriveNodesRemoving(tx, row.workspaceId, row.id, { nodeIds: sorted.remove, now });
  });
  if (!owned) return { ok: true, value: "superseded" };
  const ended = page.newStartPageToken !== undefined;
  if (!moved) return { ok: true, value: { cursorId: cursor.id, ended: false, changes: 0, queued: 0, removing: 0 } };
  return {
    ok: true,
    value: { cursorId: cursor.id, ended, changes: page.changes.length, queued: sorted.requeue.length, removing },
  };
}

/**
 * The cycle ended: its work list is empty again. One log line with how many changes it read, how many nodes it put
 * back on the work list and how many the Core took out, and the time it took: ids and numbers only (ADR-0014).
 */
export function endDriveCycle(
  deps: Pick<Deps, "clock" | "logger">,
  input: SyncWorkflowInput & { startedAtMs: number; changes: number; queued: number; removed: number },
): void {
  deps.logger.info("drive cycle finished", {
    ...syncLogFields(input),
    changes: input.changes,
    queued: input.queued,
    removed: input.removed,
    durationMs: deps.clock.now().getTime() - input.startedAtMs,
  });
}
