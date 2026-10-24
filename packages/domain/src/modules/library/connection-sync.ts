import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type {
  SourceChild,
  SourceDocument,
  SourceRoot,
  SourceRootList,
  SourceSync,
} from "../../ports/library-sources.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findSyncedConnection, type SyncedConnectionRecord, setConnectionDataSource } from "./connections.repo.ts";
import { askFullLoad } from "./full-load.ts";

// #251, #253: what an Owner syncs from a Connection authorized by OAuth, to Notion or Google Drive. The roots, the selection and the sync's state live
// in the Connectors (ADR-0046: the state is theirs, not copied here); the API decides who may ask, and makes sure the
// Connection has its data source in the Core and its connector in the Connectors before it asks.

type SyncDeps = Pick<Deps, "db" | "logger" | "libraryIndex" | "librarySources">;
type ConnectionError = { code: "forbidden" } | { code: "connection_not_found" };

const NOT_STARTED: SourceSync = {
  connectionState: "authorized",
  reconnectReason: null,
  needsReconnectingSince: null,
  status: "not_started",
  selection: [],
  documents: 0,
  truncated: 0,
  failed: 0,
  skipped: { unsupportedType: 0, tooLarge: 0 },
  startedAt: null,
  finishedAt: null,
  errorCode: null,
  delayedCode: null,
  delayedSince: null,
};

/**
 * The Connection, for whoever manages the Library: `forbidden` before anything is looked for, so a member learns
 * nothing of it, and `connection_not_found` for one of another workspace, removed, or of the files.
 */
async function sourceConnection(deps: SyncDeps, auth: AuthContext, connectionId: string) {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const });
  const connection = await findSyncedConnection(deps.db, auth, connectionId);
  if (!connection) return err({ code: "connection_not_found" as const });
  // ADR-0051: a full load whose word was lost is asked again whenever the Owner looks at the Connection, not only if
  // they reconnect again; if the Connectors still do not take it, it stays pending for the next look.
  if (connection.fullLoadPending && connection.credentialGrant !== null) {
    await askFullLoad(deps, auth, { id: connection.id, grant: connection.credentialGrant });
  }
  return ok(connection);
}

/**
 * The data source of the Connection in the Core and its connector in the Connectors, created the first time. Each
 * step is idempotent (the Core gives the same data source to the same Connection, the Connectors keep one connector
 * per Connection), and none is called inside a transaction (ADR-0046).
 */
async function ensureConnector(deps: SyncDeps, auth: AuthContext, connection: SyncedConnectionRecord): Promise<void> {
  let dataSourceId = connection.dataSourceId;
  if (dataSourceId === null) {
    dataSourceId = await deps.libraryIndex.ensureDataSource(auth.workspaceId, {
      connectionId: toPublicId("connection", connection.id),
      name: connection.name,
      kind: connection.provider,
    });
    await setConnectionDataSource(deps.db, auth, connection.id, dataSourceId);
  }
  await deps.librarySources.ensureConnector({
    workspaceId: auth.workspaceId,
    connectionId: connection.id,
    provider: connection.provider,
    dataSourceId,
    credentialId: connection.credentialId,
  });
}

/**
 * The roots at the top of what the Connection's account sees, each marked when selected: pages and databases of
 * Notion, folders and shared drives of Google Drive.
 */
export async function listConnectionRoots(
  deps: SyncDeps,
  auth: AuthContext,
  input: { connectionId: string },
): Promise<Result<SourceRootList, ConnectionError | { code: "source_unavailable" }>> {
  const connection = await sourceConnection(deps, auth, input.connectionId);
  if (!connection.ok) return connection;
  await ensureConnector(deps, auth, connection.value);
  return deps.librarySources.listRoots(auth.workspaceId, connection.value.id);
}

/**
 * #318: the Owner asks for the roots to be read again, to see what was shared with the Connection's account since the
 * last read; the roots as last read answer meanwhile, with the read under way.
 */
export async function refreshConnectionRoots(
  deps: SyncDeps,
  auth: AuthContext,
  input: { connectionId: string },
): Promise<Result<SourceRootList, ConnectionError | { code: "source_unavailable" }>> {
  const connection = await sourceConnection(deps, auth, input.connectionId);
  if (!connection.ok) return connection;
  await ensureConnector(deps, auth, connection.value);
  return deps.librarySources.refreshRoots(auth.workspaceId, connection.value.id);
}

/**
 * The Owner selects the roots to sync, replacing the ones before, and the initial load of them and of what is under
 * them starts. The selection is always dynamic (#2): a page created under a root later belongs to it.
 */
export async function selectConnectionRoots(
  deps: SyncDeps,
  auth: AuthContext,
  input: { connectionId: string; rootIds: string[] },
): Promise<Result<SourceSync, ConnectionError | { code: "source_unavailable" } | { code: "root_not_found" }>> {
  const connection = await sourceConnection(deps, auth, input.connectionId);
  if (!connection.ok) return connection;
  await ensureConnector(deps, auth, connection.value);
  const selected = await deps.librarySources.selectRoots(auth.workspaceId, connection.value.id, input.rootIds);
  // ADR-0014: ids and a count; the titles of the roots stay out.
  deps.logger.info("connection selection changed", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    connectionId: toPublicId("connection", connection.value.id),
    actorId: toPublicId("user", auth.userId),
    roots: input.rootIds.length,
    outcome: selected.ok ? "syncing" : selected.error.code,
  });
  return selected;
}

/** How the sync of the Connection stands: not started until the Owner selects. */
export async function getConnectionSync(
  deps: SyncDeps,
  auth: AuthContext,
  input: { connectionId: string },
): Promise<Result<SourceSync, ConnectionError>> {
  const connection = await sourceConnection(deps, auth, input.connectionId);
  if (!connection.ok) return connection;
  return ok((await deps.librarySources.readSync(auth.workspaceId, connection.value.id)) ?? NOT_STARTED);
}

/**
 * #298: what is under a node of the Connection's source, as its account sees it now, for the choice of what to sync:
 * the pages and databases under a page of Notion, the folders of a folder or a shared drive of Google Drive.
 */
export async function listConnectionChildren(
  deps: SyncDeps,
  auth: AuthContext,
  input: { connectionId: string; node: { id: string; kind: SourceRoot["kind"] } },
): Promise<Result<SourceChild[], ConnectionError | { code: "source_unavailable" } | { code: "node_not_found" }>> {
  const connection = await sourceConnection(deps, auth, input.connectionId);
  if (!connection.ok) return connection;
  await ensureConnector(deps, auth, connection.value);
  return deps.librarySources.listChildren(auth.workspaceId, connection.value.id, input.node);
}

/** A document cut or skipped, named: by the Core, or by the Connectors for a file the Core never had. */
export type ListedSourceDocument = Omit<SourceDocument, "name" | "parentId"> & {
  title: string | null;
  parentTitle: string | null;
};

/** The Core answers for at most this many ids at a time (ADR-0045); a page has at most 100, and as many parents. */
const FIND_LIMIT = 256;

/**
 * #298: a page of the Connection's documents cut at the ceiling of text, or of the files its sync skipped, each with
 * its title and the title of the node it sits in, never its text. The Connectors keep the nodes and the reasons; the
 * Core, the titles of what it indexed, asked once for the page. A title the Core does not have yet is null.
 */
export async function listConnectionDocuments(
  deps: SyncDeps,
  auth: AuthContext,
  input: { connectionId: string; list: "cut" | "skipped"; after?: string | undefined; limit: number },
): Promise<Result<{ documents: ListedSourceDocument[]; nextCursor: string | null }, ConnectionError>> {
  const connection = await sourceConnection(deps, auth, input.connectionId);
  if (!connection.ok) return connection;
  const { dataSourceId } = connection.value;
  const page =
    dataSourceId === null
      ? undefined
      : await deps.librarySources.listDocuments(auth.workspaceId, connection.value.id, {
          list: input.list,
          after: input.after,
          limit: input.limit,
        });
  if (dataSourceId === null || page === undefined) return ok({ documents: [], nextCursor: null });
  const ids = [
    ...new Set(
      page.documents.flatMap((document) => [
        ...(document.name === null ? [document.id] : []),
        ...(document.parentId === null ? [] : [document.parentId]),
      ]),
    ),
  ];
  const titles = new Map<string, string>();
  for (let start = 0; start < ids.length; start += FIND_LIMIT) {
    const nodes = await deps.libraryIndex.findNodes(
      auth.workspaceId,
      dataSourceId,
      ids.slice(start, start + FIND_LIMIT),
    );
    for (const node of nodes ?? []) titles.set(node.id, node.title);
  }
  return ok({
    documents: page.documents.map(({ name, parentId, ...document }) => ({
      ...document,
      title: name ?? titles.get(document.id) ?? null,
      parentTitle: parentId === null ? null : (titles.get(parentId) ?? null),
    })),
    nextCursor: page.nextCursor,
  });
}
