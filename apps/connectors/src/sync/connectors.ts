import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import type { SkipReason } from "../drive/file-types.ts";
import { listDriveRoots, listFolderChildren } from "../drive/read.ts";
import { listRoots as listNotionRoots, listPageChildren } from "../notion/read.ts";
import { type DriveApi, DriveApiError } from "../ports/drive-api.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import { syncWorkflowId } from "../queues.ts";
import { needReconnecting, reconnectConnector } from "./connection-state.ts";
import { countDriveDocuments, type ListedNode, listDriveNodes, queueDriveNodes } from "./drive.repo.ts";
import { startDriveFullRead } from "./drive-cursors.ts";
import { driveFor, finishDriveSync } from "./drive-sync.ts";
import { finishNotionSync, notionFor } from "./notion-sync.ts";
import {
  type ConnectorRow,
  countDocuments,
  findConnector,
  insertConnectorIfMissing,
  listCutNodes,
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
  /** #298: since when it needs reconnecting; null while authorized, or unknown for one marked before it was kept. */
  needsReconnectingSince: Date | null;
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

/**
 * A read of the connector's source through its token: Notion's or Drive's, by its provider. A token the vault no longer
 * gives, or the provider refuses, marks the connector as needing reconnecting (#255); either, or the source down, is
 * the source unavailable. A node the source does not give (gone, or not seen by the account) is `node_not_found`.
 */
async function readSource<T>(
  deps: Deps,
  row: ConnectorRow,
  what: "roots" | "children",
  read: { notion: (api: NotionApi) => Promise<T>; drive: (api: DriveApi) => Promise<T> },
): Promise<{ ok: true; value: T } | { ok: false; error: SourceUnavailable | { code: "node_not_found" } }> {
  const source = row.provider === "google_drive" ? "drive" : "notion";
  const fields = {
    workspaceId: toPublicId("workspace", row.workspaceId),
    connectionId: toPublicId("connection", row.id),
  };
  const api =
    row.provider === "google_drive"
      ? await driveFor(deps, row).then((drive) =>
          drive.ok ? { ok: true as const, run: () => read.drive(drive.value) } : drive,
        )
      : await notionFor(deps, row).then((notion) =>
          notion.ok ? { ok: true as const, run: () => read.notion(notion.value) } : notion,
        );
  if (!api.ok) {
    deps.logger.warn(`${source} source unavailable`, { ...fields, code: api.error.code });
    if (api.error.code === "credential_invalid") await needReconnecting(deps, row, "credential_invalid");
    return { ok: false, error: { code: "source_unavailable" } };
  }
  try {
    return { ok: true, value: await api.run() };
  } catch (error) {
    if (!(error instanceof DriveApiError) && !(error instanceof NotionApiError)) throw error;
    // ADR-0014: the code only; the message names the path, and the token never is in it.
    deps.logger.warn(`${source} ${what} unavailable`, { ...fields, code: error.code });
    if (error.code === "unauthorized") await needReconnecting(deps, row, "provider_unauthorized");
    if (error.code === "not_found") return { ok: false, error: { code: "node_not_found" } };
    return { ok: false, error: { code: "source_unavailable" } };
  }
}

/** The roots of the connector's source through its token, or the source unavailable (token refused, source down). */
async function rootsOf(
  deps: Deps,
  row: ConnectorRow,
): Promise<{ ok: true; value: Root[] } | { ok: false; error: SourceUnavailable }> {
  const roots = await readSource<Root[]>(deps, row, "roots", { notion: listNotionRoots, drive: listDriveRoots });
  return roots.ok ? roots : { ok: false, error: { code: "source_unavailable" } };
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
    needsReconnectingSince: row.needsReconnectingSince,
    status: row.syncStatus,
    selection: row.selection,
    ...counts,
    startedAt: row.syncStartedAt,
    finishedAt: row.syncFinishedAt,
    errorCode: row.syncErrorCode,
  };
}

/**
 * #298: a page of the connector's documents cut at the ceiling of text, or of the files its sync skipped, after the
 * row `after`; undefined for a connector the workspace lacks. Only nodes, the parent each sits in and the reason: the
 * Core names the documents it has, and only a skipped file carries its own name.
 */
export async function listConnectorDocuments(
  deps: Pick<Deps, "db">,
  input: ConnectorKey & { list: "cut" | "skipped"; after: string | undefined; limit: number },
): Promise<{ documents: Omit<ListedNode, "id">[]; nextCursor: string | null } | undefined> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return undefined;
  const page = { list: input.list, after: input.after, limit: input.limit };
  const rows =
    row.provider === "google_drive"
      ? await listDriveNodes(deps.db, input.workspaceId, input.connectorId, page)
      : input.list === "skipped"
        ? []
        : (await listCutNodes(deps.db, input.workspaceId, input.connectorId, page)).map((node) => ({
            ...node,
            name: null,
            reason: "cut" as const,
          }));
  const shown = rows.slice(0, input.limit);
  return {
    documents: shown.map(({ id: _, ...document }) => document),
    nextCursor: rows.length > input.limit ? (shown.at(-1)?.id ?? null) : null,
  };
}

/**
 * #298: what is under a node of the connector's source, as its account sees it now, for the choice of what to sync: the
 * pages and databases among a page's blocks, or the folders of a folder or a shared drive. A database opens into
 * nothing there, nor a node of the other provider's kind; a node the account does not see is `node_not_found`.
 */
export async function listConnectorChildren(
  deps: Deps,
  input: ConnectorKey & { nodeId: string; kind: Root["kind"] },
): Promise<
  { ok: true; value: Root[] } | { ok: false; error: NotFound | SourceUnavailable | { code: "node_not_found" } }
> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return { ok: false, error: { code: "not_found" } };
  const { kind, nodeId } = input;
  const opens = row.provider === "google_drive" ? kind === "folder" || kind === "shared_drive" : kind === "page";
  if (!opens) return { ok: true, value: [] };
  return readSource<Root[]>(deps, row, "children", {
    notion: (api) => listPageChildren(api, nodeId),
    drive: (api) => listFolderChildren(api, { nodeId, kind: kind === "shared_drive" ? kind : "folder" }),
  });
}
