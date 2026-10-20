import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { driveItemOf } from "../drive/file-types.ts";
import { driveIdOf, driveNodeId, versionOf } from "../drive/read.ts";
import { childParents } from "../notion/parents.ts";
import { type DriveApi, DriveApiError, type DriveChange, type DriveFile } from "../ports/drive-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { hasQueuedUpsertOf } from "../upserts/upserts.repo.ts";
import {
  advanceDriveCursor,
  askDriveRemoval,
  type DriveNodeRow,
  type DriveNodeToSync,
  driveCursorsOf,
  driveNodesByNodeId,
  markDriveNodesRemoving,
  markUnreachedDriveNodesRemoving,
  queueDriveNodes,
  removingDriveNodes,
  replaceDriveCursors,
  requeueDriveNodes,
  requeueMarkedDriveNodes,
  settleDriveRemoval,
} from "./drive.repo.ts";
import { asOwner, driveFor, driveInterruption, type SyncFailure } from "./drive-sync.ts";
import { type ConnectorRow, findConnector, lockSyncOwner, startConnectorSync } from "./sync.repo.ts";

// #254: the incremental cycle of a synced Google Drive connector, by Drive's changes (`changes.list`), as Dust's
// connector does (temporal/activities/incremental_sync.ts, commit 8320e01b96ba8533f2771360004e50733a2682db; the code here
// is ours). Before its initial load reads Drive, a sync takes a cursor in the changes of the account and one in those of
// each shared drive of a selected root it is a member of. Each cycle reads every cursor to its end, page after page, and
// sorts each change: a file or a folder inside the selection (under a folder the sync reached and did not take out, or a
// selected root) goes back on the work list, with its parents now; one deleted, in the trash or moved out leaves the
// Core, with what a folder holds. The sync's batches read the work list as they read the initial load. Taking a node
// out of the Core is a removal, asked off the queue and outside of any transaction (ADR-0049 of #252). A cursor Drive no
// longer takes starts the sync again, a full read whose end takes out what it did not find. Every write holds the sync
// as the connector's: a sync a newer selection replaced finds nothing to do.

/** Nodes per batch of removals: one call to the Core each. */
const REMOVALS_PER_BATCH = 10;

/** A step of the cycle, as the workflow reads it: ids and numbers only. */
type Step<T> = { ok: true; value: T } | { ok: false; error: SyncFailure };

const fields = (row: { workspaceId: string; id: string }, syncId: string) => ({
  workspaceId: toPublicId("workspace", row.workspaceId),
  connectionId: toPublicId("connection", row.id),
  syncId: syncWorkflowId(syncId),
});

/** The connector, while `syncId` is its sync; undefined once a newer selection replaced it. */
async function ownedConnector(deps: Pick<Deps, "db">, input: SyncWorkflowInput): Promise<ConnectorRow | undefined> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  return row?.syncId === input.syncId ? row : undefined;
}

/** Every item of a list of Drive, page after page, to its last one. */
async function allSharedDrives(api: DriveApi): Promise<Set<string>> {
  const ids = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await api.sharedDrives(pageToken);
    for (const drive of page.items) ids.add(drive.id);
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return ids;
}

/**
 * The shared drives whose changes the sync reads, as Dust's `getDrivesToSync`: a selected shared drive, and the shared
 * drive of a selected folder, when the account is a member of it. A folder of a shared drive it is not a member of (one
 * shared with it directly) comes in the account's own changes. A selected folder Drive no longer gives is none's.
 */
async function drivesOfSelection(api: DriveApi, roots: DriveNodeRow[]): Promise<string[]> {
  const members = await allSharedDrives(api);
  const drives = new Set<string>();
  for (const root of roots) {
    if (root.kind === "shared_drive") {
      if (members.has(driveIdOf(root.nodeId))) drives.add(driveIdOf(root.nodeId));
      continue;
    }
    let folder: DriveFile;
    try {
      folder = await api.file(driveIdOf(root.nodeId));
    } catch (error) {
      if (error instanceof DriveApiError && error.code === "not_found") continue;
      throw error;
    }
    if (folder.driveId !== undefined && members.has(folder.driveId)) drives.add(folder.driveId);
  }
  return [...drives].sort();
}

/**
 * The sync takes its cursors in Drive's changes before its initial load reads anything, so a change during the load is
 * read by the first cycle: one for the account's own changes and one for each shared drive of the selection.
 */
export async function startDriveCursors(
  deps: Pick<Deps, "db" | "clock" | "vault" | "drive">,
  input: SyncWorkflowInput,
): Promise<Step<"done" | "superseded" | { waitMs: number }>> {
  const row = await ownedConnector(deps, input);
  if (!row) return { ok: true, value: "superseded" };
  const drive = await driveFor(deps, row);
  if (!drive.ok) return drive;
  const roots = await driveNodesByNodeId(deps.db, row.workspaceId, row.id, row.selection);
  let items: { driveId: string | null; pageToken: string }[];
  try {
    items = [{ driveId: null, pageToken: await drive.value.startPageToken(undefined) }];
    for (const driveId of await drivesOfSelection(drive.value, roots)) {
      items.push({ driveId, pageToken: await drive.value.startPageToken(driveId) });
    }
  } catch (error) {
    if (!(error instanceof DriveApiError)) throw error;
    return driveInterruption(error);
  }
  const now = deps.clock.now();
  const owned = await asOwner(deps, input, (tx) =>
    replaceDriveCursors(tx, row.workspaceId, row.id, { syncId: input.syncId, now, ids: () => uuidv7(now), items }),
  );
  return { ok: true, value: owned ? "done" : "superseded" };
}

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
 * `superseded` once a newer selection took the connector; the wait Google asked for when it still rate limits.
 */
export async function findDriveChanges(
  deps: Pick<Deps, "db" | "clock" | "vault" | "drive">,
  input: SyncWorkflowInput & { after: string | null },
): Promise<
  Step<"done" | "lost" | "superseded" | { waitMs: number } | (PageCounts & { cursorId: string; ended: boolean })>
> {
  const row = await ownedConnector(deps, input);
  if (!row) return { ok: true, value: "superseded" };
  const cursors = await driveCursorsOf(deps.db, row.workspaceId, row.id, input.syncId);
  // Without a cursor, nothing says what changed since the load: as one Drive no longer takes.
  if (cursors.length === 0) return { ok: true, value: "lost" };
  const cursor = cursors.find((each) => input.after === null || each.id > input.after);
  if (cursor === undefined) return { ok: true, value: "done" };
  const drive = await driveFor(deps, row);
  if (!drive.ok) return drive;
  let page: Awaited<ReturnType<DriveApi["changes"]>>;
  try {
    page = await drive.value.changes(cursor.pageToken, cursor.driveId ?? undefined);
  } catch (error) {
    if (!(error instanceof DriveApiError)) throw error;
    if (error.code === "cursor_invalid") return { ok: true, value: "lost" };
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
 * The initial load of the sync reached all it reaches: the connector's nodes it did not reach start to leave the Core,
 * those of a root the Owner no longer selects and those a full read after a lost cursor did not find.
 */
export async function pruneDriveSync(
  deps: Pick<Deps, "db" | "clock">,
  input: SyncWorkflowInput,
): Promise<"superseded" | { removing: number }> {
  let removing = 0;
  const now = deps.clock.now();
  const owned = await asOwner(deps, input, async (tx) => {
    removing = await markUnreachedDriveNodesRemoving(tx, input.workspaceId, input.connectorId, {
      syncId: input.syncId,
      now,
    });
  });
  return owned ? { removing } : "superseded";
}

/**
 * Takes the node out of the Core, as ADR-0049 of #252 does for Notion: the removal is asked in a transaction that holds
 * the sync as the connector's, and the Core is called after it closes, so a newer selection never waits for the Core.
 * Whatever the Core answers, a node that ought to be in the Core by then goes on the work list again; a node still
 * waiting for it is `removed` once the Core took it out. A removal that never answers (the network, the deadline) stays
 * the node's mark, and the batch is tried again. A node whose document is still on the queue is left for the next
 * pass, for the upsert would land after the removal.
 */
async function removeNode(
  deps: Pick<Deps, "db" | "core" | "clock">,
  input: SyncWorkflowInput,
  row: ConnectorRow,
  node: DriveNodeRow,
): Promise<Step<"removed" | "kept" | "superseded">> {
  const now = deps.clock.now();
  const removalId = uuidv7(now);
  let asked: Date | undefined;
  const owned = await asOwner(deps, input, async (tx) => {
    const document = { dataSourceId: row.dataSourceId, documentId: node.nodeId };
    if (await hasQueuedUpsertOf(tx, row.workspaceId, document)) return;
    asked = await askDriveRemoval(tx, row.workspaceId, node.id, { removalId, now });
  });
  if (!owned) return { ok: true, value: "superseded" };
  if (asked === undefined) return { ok: true, value: "kept" };
  const taken = await deps.core.removeDocument({
    workspace_id: toPublicId("workspace", row.workspaceId),
    data_source_id: toPublicId("dataSource", row.dataSourceId),
    document_id: node.nodeId,
  });
  const settled =
    taken.ok || taken.error.answered
      ? await settleDriveRemoval(deps.db, row.workspaceId, row.id, {
          nodeRowId: node.id,
          removalId,
          askedAt: asked,
          taken: taken.ok,
          now: deps.clock.now(),
        })
      : "unchanged";
  if (taken.ok) return { ok: true, value: settled === "removed" ? "removed" : "kept" };
  return { ok: false, error: { code: taken.error.code, retryable: taken.error.code === "core_unavailable" } };
}

/**
 * One batch of the nodes waiting to leave the Core, after the row `after`: where the next one starts (null: none is
 * left in this pass) and how many the Core took out. `superseded` once a newer selection took the connector; the Core
 * down is for another attempt, and a refusal ends the sync in error.
 */
export async function removeDriveBatch(
  deps: Pick<Deps, "db" | "core" | "clock">,
  input: SyncWorkflowInput & { after: string | null },
): Promise<Step<"superseded" | { next: string | null; removed: number }>> {
  const row = await ownedConnector(deps, input);
  if (!row) return { ok: true, value: "superseded" };
  const nodes = await removingDriveNodes(deps.db, row.workspaceId, row.id, input.after, REMOVALS_PER_BATCH);
  if (nodes.length === 0) return { ok: true, value: { next: null, removed: 0 } };
  let removed = 0;
  for (const node of nodes) {
    const outcome = await removeNode(deps, input, row, node);
    if (!outcome.ok) return outcome;
    if (outcome.value === "superseded") return { ok: true, value: "superseded" };
    if (outcome.value === "removed") removed += 1;
  }
  return { ok: true, value: { next: nodes.at(-1)?.id ?? null, removed } };
}

/** An id for the sync that starts again after a lost cursor, taken once and kept in the workflow's history. */
export function newDriveSyncId(deps: Pick<Deps, "clock">): string {
  return uuidv7(deps.clock.now());
}

/**
 * Drive no longer takes a cursor of the sync: nothing says what changed since. The connector starts the sync
 * `newSyncId`, of the same selection, a full read whose end takes out of the Core what it did not find; each node it
 * reaches keeps its document, which the Core holds once by its id. Idempotent: again after the switch, it only launches
 * the new sync's workflow, once. `superseded` when a newer selection took the connector first.
 */
export async function restartDriveSync(
  deps: Pick<Deps, "db" | "clock" | "logger" | "syncLauncher">,
  input: SyncWorkflowInput & { newSyncId: string },
): Promise<"restarted" | "superseded"> {
  const now = deps.clock.now();
  const switched = await deps.db.transaction(async (tx) => {
    if (await lockSyncOwner(tx, input.workspaceId, input.connectorId, input.newSyncId)) return "already" as const;
    // Held to the commit, as a cycle's writes: a newer selection waits for the restart and is never undone by it.
    if (!(await lockSyncOwner(tx, input.workspaceId, input.connectorId, input.syncId))) return "superseded" as const;
    const row = await findConnector(tx, input.workspaceId, input.connectorId);
    if (!row) return "superseded" as const;
    const roots = (await driveNodesByNodeId(tx, row.workspaceId, row.id, row.selection)).flatMap((node) =>
      node.parents.length === 1 && node.kind !== "file"
        ? [{ nodeId: node.nodeId, kind: node.kind, parents: [node.nodeId] }]
        : [],
    );
    await startConnectorSync(tx, row.workspaceId, row.id, { syncId: input.newSyncId, selection: row.selection, now });
    await queueDriveNodes(tx, row.workspaceId, row.id, {
      syncId: input.newSyncId,
      now,
      ids: () => uuidv7(now),
      items: roots,
    });
    return "switched" as const;
  });
  if (switched === "superseded") return "superseded";
  await deps.syncLauncher.launch({
    workspaceId: input.workspaceId,
    connectorId: input.connectorId,
    syncId: input.newSyncId,
    provider: "google_drive",
  });
  if (switched === "switched") {
    deps.logger.warn("drive sync restarted", {
      ...fields({ workspaceId: input.workspaceId, id: input.connectorId }, input.newSyncId),
      previousSyncId: syncWorkflowId(input.syncId),
      reason: "cursor_lost",
    });
  }
  return "restarted";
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
    ...fields({ workspaceId: input.workspaceId, id: input.connectorId }, input.syncId),
    changes: input.changes,
    queued: input.queued,
    removed: input.removed,
    durationMs: deps.clock.now().getTime() - input.startedAtMs,
  });
}
