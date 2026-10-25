import { toPublicId } from "@agora/contracts";
import type { Deps } from "../deps.ts";
import { listDriveRoots, listFolderChildren } from "../drive/read.ts";
import { byTitle } from "../notion/parents.ts";
import { listRoots as listNotionRoots, listPageChildren } from "../notion/read.ts";
import { type DriveApi, DriveApiError } from "../ports/drive-api.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import { needReconnecting } from "./connection-state.ts";
import { type ConnectorKey, type NotFound, reconnectConnection } from "./connectors.ts";
import { driveFor } from "./drive-sync.ts";
import { storedRoots } from "./notion-roots.repo.ts";
import { requestRootsRead } from "./notion-roots.ts";
import { notionFor } from "./notion-sync.ts";
import { type ConnectorRow, findConnector } from "./sync.repo.ts";
import { ConnectorMoved, connectionRead } from "./watched-api.ts";

// #251, #253, #318: the roots of a connector's source as the API lists them, Notion's as the Connectors keep them and
// Google Drive's read now, and an Owner's refresh of Notion's; #298: what is under a node of the source. As in
// connectors.ts, every read is limited to the workspace the API names.

/** A root of a source: a page or a database of Notion, a folder or a shared drive of Google Drive. */
export type Root = { nodeId: string; kind: "page" | "database" | "folder" | "shared_drive"; title: string };

export type SourceUnavailable = { code: "source_unavailable" };

/** Notion's API with the connector's token, or why the source cannot be read now. */
export async function notionOf(deps: Deps, row: ConnectorRow) {
  const notion = await notionFor(deps, row, connectionRead(row));
  if (!notion.ok) {
    deps.logger.warn("notion source unavailable", {
      workspaceId: toPublicId("workspace", row.workspaceId),
      connectionId: toPublicId("connection", row.id),
      code: notion.error.code,
    });
  }
  return notion;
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
      ? await driveFor(deps, row, connectionRead(row)).then((drive) =>
          drive.ok ? { ok: true as const, run: () => read.drive(drive.value) } : drive,
        )
      : await notionFor(deps, row, connectionRead(row)).then((notion) =>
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
    if (error instanceof ConnectorMoved) return { ok: false, error: { code: "source_unavailable" } };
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
export async function readRoots(deps: Deps, row: ConnectorRow) {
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
