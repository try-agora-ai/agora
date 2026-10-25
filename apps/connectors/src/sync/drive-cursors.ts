import { uuidv7 } from "@agora/domain/ids";
import type { Tx } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { driveIdOf } from "../drive/read.ts";
import { type DriveApi, DriveApiError, type DriveFile } from "../ports/drive-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { pausedFor } from "./connection-state.ts";
import { type DriveNodeRow, driveNodesByNodeId, queueDriveNodes, replaceDriveCursors } from "./drive.repo.ts";
import { asOwner, driveFor, driveInterruption, ownedConnector, type Step, syncLogFields } from "./drive-sync.ts";
import { type ConnectorRow, lockConnector, startConnectorSync } from "./sync.repo.ts";
import { ConnectorMoved, syncRead } from "./watched-api.ts";

// #254: the cursors of a Google Drive connector's sync in Drive's changes, as Dust's connector keeps them
// (temporal/activities/incremental_sync.ts, commit 8320e01b96ba8533f2771360004e50733a2682db; the code here is ours): one
// for the account's own changes and one for each shared drive of the selection the account is a member of, taken
// before the initial load reads anything. A cursor Drive no longer takes starts the sync again, a full read whose end
// takes out what it did not find. The cycle that reads them is in drive-cycle.ts.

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
 * read by the first cycle: one for the account's own changes and one for each shared drive of the selection. `paused`
 * while the connector needs reconnecting (#255): the cursors are taken once an Owner reconnected it.
 */
export async function startDriveCursors(
  deps: Pick<Deps, "db" | "clock" | "vault" | "drive" | "logger">,
  input: SyncWorkflowInput,
): Promise<Step<"done" | "superseded" | "paused" | { waitMs: number }>> {
  const row = await ownedConnector(deps, input);
  if (!row) return { ok: true, value: "superseded" };
  // #255: until an Owner reconnects, the step does not ask the vault again for a credential it knows does not work.
  if (row.connectionState === "needs_reconnecting") return { ok: true, value: "paused" };
  const drive = await driveFor(deps, row, syncRead(input));
  if (!drive.ok) {
    if (drive.error.code !== "credential_invalid") return drive;
    return { ok: true, value: await pausedFor(deps, row, "credential_invalid") };
  }
  const roots = await driveNodesByNodeId(deps.db, row.workspaceId, row.id, row.selection);
  let items: { driveId: string | null; pageToken: string }[];
  try {
    items = [{ driveId: null, pageToken: await drive.value.startPageToken(undefined) }];
    for (const driveId of await drivesOfSelection(drive.value, roots)) {
      items.push({ driveId, pageToken: await drive.value.startPageToken(driveId) });
    }
  } catch (error) {
    if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
    if (!(error instanceof DriveApiError)) throw error;
    if (error.code === "unauthorized") return { ok: true, value: await pausedFor(deps, row, "provider_unauthorized") };
    return driveInterruption(error);
  }
  const now = deps.clock.now();
  const owned = await asOwner(deps, input, (tx) =>
    replaceDriveCursors(tx, row.workspaceId, row.id, { syncId: input.syncId, now, ids: () => uuidv7(now), items }),
  );
  return { ok: true, value: owned ? "done" : "superseded" };
}

/**
 * Starts the sync `syncId` of the connector's selection as a full read, in the transaction `tx` that holds the
 * connector: each selected root goes back on its work list, the sync takes its own cursors before its load reads Drive,
 * and the load's end takes out of the Core what it did not find. After a lost cursor, and after a reconnection with
 * another account (#255), whose load reaches only what that account sees.
 */
export async function startDriveFullRead(
  tx: Tx,
  row: ConnectorRow,
  sync: { syncId: string; now: Date },
): Promise<void> {
  const roots = (await driveNodesByNodeId(tx, row.workspaceId, row.id, row.selection)).flatMap((node) =>
    node.parents.length === 1 && node.kind !== "file"
      ? [{ nodeId: node.nodeId, kind: node.kind, parents: [node.nodeId] }]
      : [],
  );
  await startConnectorSync(tx, row.workspaceId, row.id, {
    syncId: sync.syncId,
    selection: row.selection,
    now: sync.now,
  });
  await queueDriveNodes(tx, row.workspaceId, row.id, {
    syncId: sync.syncId,
    now: sync.now,
    ids: () => uuidv7(sync.now),
    items: roots,
  });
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
    // Held to the commit, as a cycle's writes: a newer selection waits for the restart and is never undone by it, and
    // an attempt that waited for another one finds the switch done.
    const row = await lockConnector(tx, input.workspaceId, input.connectorId);
    if (row?.syncId === input.newSyncId) return "already" as const;
    if (!row || row.syncId !== input.syncId) return "superseded" as const;
    await startDriveFullRead(tx, row, { syncId: input.newSyncId, now });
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
      ...syncLogFields({ ...input, syncId: input.newSyncId }),
      previousSyncId: syncWorkflowId(input.syncId),
      reason: "cursor_lost",
    });
  }
  return "restarted";
}
