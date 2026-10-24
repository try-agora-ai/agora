import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import type { SkipReason } from "../drive/file-types.ts";
import { reconnectConnector } from "./connection-state.ts";
import { countDriveDocuments } from "./drive.repo.ts";
import { startDriveFullRead } from "./drive-cursors.ts";
import { finishDriveSync } from "./drive-sync.ts";
import { requestRootsRead } from "./notion-roots.ts";
import { type ConnectorRow, countDocuments, findConnector, insertConnectorIfMissing } from "./sync.repo.ts";

// #251, #253: the connector of a Connection an Owner authorized by OAuth, Notion or Google Drive, as the API asks for
// it: created once, reconnected and how its sync stands; its roots are in connector-roots.ts, and the Owner's selection
// in connector-selection.ts. The API decided who may ask (ADR-0044); here, every read and write is limited to the
// workspace the API names, and a connector of another workspace is one that does not exist.

/** A connector's sync, as the API reads it: the skipped are the files of Drive the sync does not read, by reason. */
export type SyncView = {
  connectionState: ConnectorRow["connectionState"];
  reconnectReason: ConnectorRow["reconnectReason"];
  status: ConnectorRow["syncStatus"];
  selection: string[];
  documents: number;
  truncated: number;
  failed: number;
  skipped: Record<SkipReason, number>;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
};

export type ConnectorKey = { workspaceId: string; connectorId: string };
export type NotFound = { code: "not_found" };

/**
 * Creates the connector of the Connection the first time, and a Notion one starts reading its roots (#318); the same
 * Connection again changes nothing.
 */
export async function ensureConnector(
  deps: Pick<Deps, "db" | "clock" | "rootsReader">,
  input: ConnectorKey & { provider: ConnectorRow["provider"]; dataSourceId: string; credentialId: string },
): Promise<void> {
  const created = await insertConnectorIfMissing(deps.db, {
    id: input.connectorId,
    workspaceId: input.workspaceId,
    provider: input.provider,
    dataSourceId: input.dataSourceId,
    credentialId: input.credentialId,
    syncStatus: "not_started",
    createdAt: deps.clock.now(),
  });
  if (created && input.provider === "notion") await requestRootsRead(deps, input);
}

/**
 * An Owner reconnected the Connection (#255). Google Drive reconnected with another account loads the selection again,
 * through a new sync that is #254's full read, as after a lost cursor: what the old account read is not taken as read
 * by the new one, the new one reads only what it sees and takes its own cursors, and the load's end takes out of the
 * Core what it does not see. With the same account, or for Notion, which keeps its workspace, the waiting
 * sync goes on from its work list. A Connection without a connector yet has nothing to resume.
 */
export async function reconnectConnection(
  deps: Deps,
  input: ConnectorKey & { accountChanged: boolean },
): Promise<void> {
  const key = { workspaceId: input.workspaceId, connectorId: input.connectorId };
  if (!input.accountChanged) {
    await reconnectConnector(deps, key);
    return;
  }
  const now = deps.clock.now();
  const reconnected = await reconnectConnector(deps, key, async (tx, row) => {
    if (row.provider !== "google_drive" || row.selection.length === 0) return undefined;
    const syncId = uuidv7(now);
    await startDriveFullRead(tx, row, { syncId, now });
    return syncId;
  });
  if (!reconnected.ok || reconnected.newSyncId === undefined) return;
  const sync = { ...key, syncId: reconnected.newSyncId };
  try {
    await deps.syncLauncher.launch({ ...sync, provider: "google_drive" });
  } catch (error) {
    // As for a selection: without its workflow the sync would show as syncing for good; the Owner selects again.
    await finishDriveSync(deps, { ...sync, errorCode: "launch_failed" });
    throw error;
  }
}

/** Notion's sync reads every page and database it reaches: it skips none. */
const NOTHING_SKIPPED: Record<SkipReason, number> = { unsupported_type: 0, too_large: 0 };

/** How the connector's sync stands, with all the documents it reached; undefined for a connector the workspace lacks. */
export async function readConnectorSync(deps: Pick<Deps, "db">, input: ConnectorKey): Promise<SyncView | undefined> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return undefined;
  const counts =
    row.provider === "google_drive"
      ? await countDriveDocuments(deps.db, input.workspaceId, input.connectorId)
      : { ...(await countDocuments(deps.db, input.workspaceId, input.connectorId)), skipped: NOTHING_SKIPPED };
  return {
    connectionState: row.connectionState,
    reconnectReason: row.reconnectReason,
    status: row.syncStatus,
    selection: row.selection,
    ...counts,
    startedAt: row.syncStartedAt,
    finishedAt: row.syncFinishedAt,
    errorCode: row.syncErrorCode,
  };
}
