import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import type { SkipReason } from "../drive/file-types.ts";
import { listDriveRoots } from "../drive/read.ts";
import { listRoots as listNotionRoots } from "../notion/read.ts";
import { DriveApiError } from "../ports/drive-api.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import { syncWorkflowId } from "../queues.ts";
import { needReconnecting, reconnectConnector } from "./connection-state.ts";
import { countDriveDocuments, queueDriveNodes, selectedDriveRoots } from "./drive.repo.ts";
import { driveFor, finishDriveSync } from "./drive-sync.ts";
import { finishNotionSync, notionFor } from "./notion-sync.ts";
import {
  type ConnectorRow,
  countDocuments,
  findConnector,
  insertConnectorIfMissing,
  queueNodes,
  startConnectorSync,
} from "./sync.repo.ts";

// #251, #253: the connector of a Connection an Owner authorized by OAuth, Notion or Google Drive, as the API asks for
// it: created once, its roots, the Owner's selection and how its sync stands. The API decided who may ask
// (ADR-0044); here, every read and write is limited to the workspace the API names, and a connector of another
// workspace is one that does not exist.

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

/** A root of a source: a page or a database of Notion, a folder or a shared drive of Google Drive. */
type Root = { nodeId: string; kind: "page" | "database" | "folder" | "shared_drive"; title: string };

type ConnectorKey = { workspaceId: string; connectorId: string };
type NotFound = { code: "not_found" };
type SourceUnavailable = { code: "source_unavailable" };

/** Creates the connector of the Connection the first time; the same Connection again changes nothing. */
export async function ensureConnector(
  deps: Pick<Deps, "db" | "clock">,
  input: ConnectorKey & { provider: ConnectorRow["provider"]; dataSourceId: string; credentialId: string },
): Promise<void> {
  await insertConnectorIfMissing(deps.db, {
    id: input.connectorId,
    workspaceId: input.workspaceId,
    provider: input.provider,
    dataSourceId: input.dataSourceId,
    credentialId: input.credentialId,
    syncStatus: "not_started",
    createdAt: deps.clock.now(),
  });
}

/** Notion's API with the connector's token, or why the source cannot be read now. */
async function notionOf(deps: Deps, row: ConnectorRow) {
  const notion = await notionFor(deps, row);
  if (!notion.ok) {
    deps.logger.warn("notion source unavailable", {
      workspaceId: toPublicId("workspace", row.workspaceId),
      connectionId: toPublicId("connection", row.id),
      code: notion.error.code,
    });
  }
  return notion;
}

/** The roots of Drive through the connector's token, or the source unavailable (token refused, Google down). */
async function driveRootsOf(
  deps: Deps,
  row: ConnectorRow,
): Promise<{ ok: true; value: Root[] } | { ok: false; error: SourceUnavailable }> {
  const fields = {
    workspaceId: toPublicId("workspace", row.workspaceId),
    connectionId: toPublicId("connection", row.id),
  };
  const drive = await driveFor(deps, row);
  if (!drive.ok) {
    deps.logger.warn("drive source unavailable", { ...fields, code: drive.error.code });
    if (drive.error.code === "credential_invalid") await needReconnecting(deps, row, "credential_invalid");
    return { ok: false, error: { code: "source_unavailable" } };
  }
  try {
    return { ok: true, value: await listDriveRoots(drive.value) };
  } catch (error) {
    if (!(error instanceof DriveApiError)) throw error;
    // ADR-0014: the code only; the message names the path, and the token never is in it.
    deps.logger.warn("drive roots unavailable", { ...fields, code: error.code });
    if (error.code === "unauthorized") await needReconnecting(deps, row, "provider_unauthorized");
    return { ok: false, error: { code: "source_unavailable" } };
  }
}

/** The roots of the connector's source through its token, or the source unavailable (token refused, source down). */
async function rootsOf(
  deps: Deps,
  row: ConnectorRow,
): Promise<{ ok: true; value: Root[] } | { ok: false; error: SourceUnavailable }> {
  if (row.provider === "google_drive") return driveRootsOf(deps, row);
  const notion = await notionOf(deps, row);
  if (!notion.ok) {
    if (notion.error.code === "credential_invalid") await needReconnecting(deps, row, "credential_invalid");
    return { ok: false as const, error: { code: "source_unavailable" as const } };
  }
  try {
    return { ok: true as const, value: await listNotionRoots(notion.value) };
  } catch (error) {
    if (!(error instanceof NotionApiError)) throw error;
    // ADR-0014: the code only; the message names the path, and the token never is in it.
    deps.logger.warn("notion roots unavailable", {
      workspaceId: toPublicId("workspace", row.workspaceId),
      connectionId: toPublicId("connection", row.id),
      code: error.code,
    });
    if (error.code === "unauthorized") await needReconnecting(deps, row, "provider_unauthorized");
    return { ok: false as const, error: { code: "source_unavailable" as const } };
  }
}

/**
 * The roots through the connector's token. A connector that needed reconnecting and reads its source again has a
 * credential that works (#255): an Owner reconnected it and the word did not reach the Connectors, or the provider
 * takes the token again; it is authorized again, and its sync goes on. Google Drive, which takes another account, loads
 * its selection again, as for a reconnection with another account: without the word, the Connectors cannot know the
 * account stayed the same, and a full load too many costs less than the old account's reads kept for the new one.
 */
async function readRoots(deps: Deps, row: ConnectorRow) {
  const roots = await rootsOf(deps, row);
  if (roots.ok && row.connectionState === "needs_reconnecting") {
    await reconnectConnection(deps, {
      workspaceId: row.workspaceId,
      connectorId: row.id,
      accountChanged: row.provider === "google_drive",
    });
  }
  return roots;
}

/**
 * An Owner reconnected the Connection (#255). Google Drive reconnected with another account loads the selection again,
 * through a new sync, as a new connection would: what the old account read is not taken as read by the new one, and
 * the new one reads only what it sees. With the same account, or for Notion, which keeps its workspace, the waiting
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
    const roots = await selectedDriveRoots(tx, input.workspaceId, input.connectorId, row.selection);
    await startConnectorSync(tx, input.workspaceId, input.connectorId, { syncId, selection: row.selection, now });
    await queueDriveNodes(tx, input.workspaceId, input.connectorId, {
      syncId,
      now,
      ids: () => uuidv7(now),
      items: roots.map((root) => ({ ...root, parents: [root.nodeId] })),
    });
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

/** The roots at the top of what the Connection's account sees, each marked when the Owner selected it. */
export async function listConnectorRoots(
  deps: Deps,
  input: ConnectorKey,
): Promise<{ ok: true; value: (Root & { selected: boolean })[] } | { ok: false; error: NotFound | SourceUnavailable }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return { ok: false, error: { code: "not_found" } };
  const roots = await readRoots(deps, row);
  if (!roots.ok) return roots;
  const selected = new Set(row.selection);
  return { ok: true, value: roots.value.map((root) => ({ ...root, selected: selected.has(root.nodeId) })) };
}

/**
 * The Owner's selection replaces the one before and starts its sync: each root goes on the work list as its own root.
 * A root the integration does not see now is refused before anything changes.
 */
export async function selectConnectorRoots(
  deps: Deps,
  input: ConnectorKey & { rootIds: string[] },
): Promise<
  { ok: true; value: SyncView } | { ok: false; error: NotFound | SourceUnavailable | { code: "root_not_found" } }
> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return { ok: false, error: { code: "not_found" } };
  const roots = await readRoots(deps, row);
  if (!roots.ok) return roots;
  const known = new Map(roots.value.map((root) => [root.nodeId, root.kind]));
  const items = input.rootIds.map((nodeId) => ({ nodeId, kind: known.get(nodeId), parents: [nodeId] }));
  if (items.some((item) => item.kind === undefined)) return { ok: false, error: { code: "root_not_found" } };

  const now = deps.clock.now();
  const syncId = uuidv7(now);
  const queue = { syncId, now, ids: () => uuidv7(now) };
  await deps.db.transaction(async (tx) => {
    await startConnectorSync(tx, input.workspaceId, input.connectorId, { syncId, selection: input.rootIds, now });
    if (row.provider === "google_drive") {
      const roots = items.flatMap(({ kind, ...item }) =>
        kind === "folder" || kind === "shared_drive" ? [{ ...item, kind }] : [],
      );
      await queueDriveNodes(tx, input.workspaceId, input.connectorId, { ...queue, items: roots });
    } else {
      const roots = items.flatMap(({ kind, ...item }) =>
        kind === "page" || kind === "database" ? [{ ...item, kind }] : [],
      );
      await queueNodes(tx, input.workspaceId, input.connectorId, { ...queue, items: roots });
    }
  });
  const sync = { workspaceId: input.workspaceId, connectorId: input.connectorId, syncId };
  try {
    await deps.syncLauncher.launch({ ...sync, provider: row.provider });
  } catch (error) {
    // Without its workflow the sync would show as syncing for good; the Owner selects again.
    const failed = { ...sync, errorCode: "launch_failed" };
    await (row.provider === "google_drive" ? finishDriveSync(deps, failed) : finishNotionSync(deps, failed));
    throw error;
  }
  // ADR-0014: ids and a count; the roots' titles stay out.
  deps.logger.info(row.provider === "google_drive" ? "drive sync started" : "notion sync started", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(syncId),
    roots: input.rootIds.length,
  });
  const view = await readConnectorSync(deps, input);
  if (!view) throw new Error("The connector is missing right after its sync started");
  return { ok: true, value: view };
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
