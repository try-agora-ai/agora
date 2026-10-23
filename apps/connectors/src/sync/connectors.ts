import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import type { SkipReason } from "../drive/file-types.ts";
import { listDriveRoots } from "../drive/read.ts";
import { byTitle } from "../notion/parents.ts";
import { listRoots as listNotionRoots, seesNow } from "../notion/read.ts";
import { DriveApiError } from "../ports/drive-api.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import { syncWorkflowId } from "../queues.ts";
import { needReconnecting, reconnectConnector } from "./connection-state.ts";
import { countDriveDocuments, queueDriveNodes } from "./drive.repo.ts";
import { startDriveFullRead } from "./drive-cursors.ts";
import { driveFor, finishDriveSync } from "./drive-sync.ts";
import { storedRoots } from "./notion-roots.repo.ts";
import { requestRootsRead } from "./notion-roots.ts";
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
type RootNotFound = { code: "root_not_found" };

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

/**
 * The roots of a connector, each marked when the Owner selected it, as of `readAt`, and whether a read of them is under
 * way (#318).
 */
export type RootList = { roots: (Root & { selected: boolean })[]; readAt: Date | null; reading: boolean };

/**
 * The roots of Notion as the last read kept them (#318), without a call to Notion. A connector whose roots were never
 * read, or whose last read stopped, starts a read; so does one that needs reconnecting, whose roots are the source
 * unavailable until a read takes its credential again (#255). Before the first read ends, the list is empty and under
 * way.
 */
async function notionRootList(
  deps: Deps,
  row: ConnectorRow,
): Promise<{ ok: true; value: RootList } | { ok: false; error: SourceUnavailable }> {
  const key = { workspaceId: row.workspaceId, connectorId: row.id };
  const unread = row.rootsReadAt === null || row.rootsReadErrorCode !== null;
  const requested = row.rootsReadId === null && (unread || row.connectionState === "needs_reconnecting");
  if (requested) await requestRootsRead(deps, key);
  const reading = row.rootsReadId !== null || requested;
  if (row.connectionState === "needs_reconnecting" || (row.rootsReadAt === null && row.rootsReadErrorCode !== null)) {
    return { ok: false, error: { code: "source_unavailable" } };
  }
  const selected = new Set(row.selection);
  const roots = row.rootsReadAt === null ? [] : await storedRoots(deps.db, row.workspaceId, row.id);
  return {
    ok: true,
    value: {
      roots: roots.sort(byTitle).map((root) => ({ ...root, selected: selected.has(root.nodeId) })),
      readAt: row.rootsReadAt,
      reading,
    },
  };
}

/**
 * The roots at the top of what the Connection's account sees, each marked when the Owner selected it: Notion's as the
 * Connectors keep them (#318), Google Drive's read now.
 */
export async function listConnectorRoots(
  deps: Deps,
  input: ConnectorKey,
): Promise<{ ok: true; value: RootList } | { ok: false; error: NotFound | SourceUnavailable }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return { ok: false, error: { code: "not_found" } };
  if (row.provider === "notion") return notionRootList(deps, row);
  const readAt = deps.clock.now();
  const roots = await readRoots(deps, row);
  if (!roots.ok) return roots;
  const selected = new Set(row.selection);
  return {
    ok: true,
    value: {
      roots: roots.value.map((root) => ({ ...root, selected: selected.has(root.nodeId) })),
      readAt,
      reading: false,
    },
  };
}

/**
 * #318: an Owner asks for Notion's roots to be read again, to list what was shared with the integration since the last
 * read: a read starts, or the one under way goes on, and the roots kept so far answer meanwhile. Google Drive's are
 * read now.
 */
export async function refreshConnectorRoots(
  deps: Deps,
  input: ConnectorKey,
): Promise<{ ok: true; value: RootList } | { ok: false; error: NotFound | SourceUnavailable }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (row?.provider === "notion") await requestRootsRead(deps, input);
  return listConnectorRoots(deps, input);
}

// #318: a selection that adds at most this many roots asks Notion for each of them, about a third of a second each;
// one that adds more follows the whole search, as the roots' read does.
const MAX_ROOTS_CHECKED_ONE_BY_ONE = 50;

/**
 * The kind of each root of the selection, checked to be one the integration sees now; `root_not_found` when one is
 * not. For Notion (#318), a root must be among the roots kept, and each one the selection adds is asked of Notion; the
 * ones already selected were checked when they were, and the sweep takes out what is no longer seen. A connector whose
 * roots were never read, or that needs reconnecting, or a selection that adds many, follows the whole search instead.
 */
async function selectedKinds(
  deps: Deps,
  row: ConnectorRow,
  rootIds: string[],
): Promise<{ ok: true; value: Map<string, Root["kind"]> } | { ok: false; error: SourceUnavailable | RootNotFound }> {
  const before = new Set(row.selection);
  const added = rootIds.filter((nodeId) => !before.has(nodeId));
  const checkOneByOne =
    row.provider === "notion" &&
    row.rootsReadAt !== null &&
    row.connectionState === "authorized" &&
    added.length <= MAX_ROOTS_CHECKED_ONE_BY_ONE;
  if (!checkOneByOne) {
    const roots = await readRoots(deps, row);
    if (!roots.ok) return roots;
    const known = new Map(roots.value.map((root) => [root.nodeId, root.kind]));
    if (rootIds.some((nodeId) => !known.has(nodeId))) return { ok: false, error: { code: "root_not_found" } };
    return { ok: true, value: known };
  }
  const known = new Map(
    (await storedRoots(deps.db, row.workspaceId, row.id)).map((root): [string, Root["kind"]] => [
      root.nodeId,
      root.kind,
    ]),
  );
  if (rootIds.some((nodeId) => !known.has(nodeId))) return { ok: false, error: { code: "root_not_found" } };
  const notion = await notionOf(deps, row);
  if (!notion.ok) {
    if (notion.error.code === "credential_invalid") await needReconnecting(deps, row, "credential_invalid");
    return { ok: false, error: { code: "source_unavailable" } };
  }
  try {
    for (const nodeId of added) {
      const kind = known.get(nodeId) === "database" ? "database" : "page";
      if (!(await seesNow(notion.value, { nodeId, kind }))) return { ok: false, error: { code: "root_not_found" } };
    }
  } catch (error) {
    if (!(error instanceof NotionApiError)) throw error;
    // ADR-0014: the code only; the message names the path, and the token never is in it.
    deps.logger.warn("notion roots unavailable", {
      workspaceId: toPublicId("workspace", row.workspaceId),
      connectionId: toPublicId("connection", row.id),
      code: error.code,
    });
    if (error.code === "unauthorized") await needReconnecting(deps, row, "provider_unauthorized");
    return { ok: false, error: { code: "source_unavailable" } };
  }
  return { ok: true, value: known };
}

/**
 * The Owner's selection replaces the one before and starts its sync: each root goes on the work list as its own root.
 * A root the integration does not see now is refused before anything changes (`selectedKinds`).
 */
export async function selectConnectorRoots(
  deps: Deps,
  input: ConnectorKey & { rootIds: string[] },
): Promise<{ ok: true; value: SyncView } | { ok: false; error: NotFound | SourceUnavailable | RootNotFound }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return { ok: false, error: { code: "not_found" } };
  const known = await selectedKinds(deps, row, input.rootIds);
  if (!known.ok) return known;
  const items = input.rootIds.map((nodeId) => ({ nodeId, kind: known.value.get(nodeId), parents: [nodeId] }));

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
