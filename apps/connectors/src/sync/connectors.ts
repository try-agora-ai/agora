import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { listRoots as listNotionRoots } from "../notion/read.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import { syncWorkflowId } from "../queues.ts";
import { finishNotionSync, notionFor } from "./notion-sync.ts";
import {
  type ConnectorRow,
  countDocuments,
  findConnector,
  insertConnectorIfMissing,
  queueNodes,
  startConnectorSync,
} from "./sync.repo.ts";

// #251: the connector of a Connection an Owner authorized by OAuth, as the API asks for it: created once, its roots,
// the Owner's selection and how its sync stands. The API decided who may ask (ADR-0044); here, every read and write is
// limited to the workspace the API names, and a connector of another workspace is one that does not exist.

/** A connector's sync, as the API reads it. */
export type SyncView = {
  status: ConnectorRow["syncStatus"];
  selection: string[];
  documents: number;
  truncated: number;
  failed: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
};

type ConnectorKey = { workspaceId: string; connectorId: string };
type NotFound = { code: "not_found" };
type SourceUnavailable = { code: "source_unavailable" };

/** Creates the connector of the Connection the first time; the same Connection again changes nothing. */
export async function ensureConnector(
  deps: Pick<Deps, "db" | "clock">,
  input: ConnectorKey & { dataSourceId: string; credentialId: string },
): Promise<void> {
  await insertConnectorIfMissing(deps.db, {
    id: input.connectorId,
    workspaceId: input.workspaceId,
    provider: "notion",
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

/** The roots of Notion through the connector's token, or the source unavailable (token refused, Notion down). */
async function rootsOf(deps: Deps, row: ConnectorRow) {
  const notion = await notionOf(deps, row);
  if (!notion.ok) return { ok: false as const, error: { code: "source_unavailable" as const } };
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
    return { ok: false as const, error: { code: "source_unavailable" as const } };
  }
}

/** The pages and databases at the top of what the integration sees, each marked when the Owner selected it. */
export async function listConnectorRoots(
  deps: Deps,
  input: ConnectorKey,
): Promise<
  | { ok: true; value: { nodeId: string; kind: "page" | "database"; title: string; selected: boolean }[] }
  | { ok: false; error: NotFound | SourceUnavailable }
> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return { ok: false, error: { code: "not_found" } };
  const roots = await rootsOf(deps, row);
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
  const roots = await rootsOf(deps, row);
  if (!roots.ok) return roots;
  const known = new Map(roots.value.map((root) => [root.nodeId, root.kind]));
  const items = input.rootIds.map((nodeId) => ({ nodeId, kind: known.get(nodeId), parents: [nodeId] }));
  if (items.some((item) => item.kind === undefined)) return { ok: false, error: { code: "root_not_found" } };

  const now = deps.clock.now();
  const syncId = uuidv7(now);
  await deps.db.transaction(async (tx) => {
    await startConnectorSync(tx, input.workspaceId, input.connectorId, { syncId, selection: input.rootIds, now });
    await queueNodes(tx, input.workspaceId, input.connectorId, {
      syncId,
      now,
      ids: () => uuidv7(now),
      items: items.flatMap((item) => (item.kind === undefined ? [] : [{ ...item, kind: item.kind }])),
    });
  });
  try {
    await deps.syncLauncher.launch({ workspaceId: input.workspaceId, connectorId: input.connectorId, syncId });
  } catch (error) {
    // Without its workflow the sync would show as syncing for good; the Owner selects again.
    await finishNotionSync(deps, {
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      syncId,
      errorCode: "launch_failed",
    });
    throw error;
  }
  // ADR-0014: ids and a count; the roots' titles stay out.
  deps.logger.info("notion sync started", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(syncId),
    roots: input.rootIds.length,
  });
  const view = await readConnectorSync(deps, input);
  if (!view) throw new Error("The connector is missing right after its sync started");
  return { ok: true, value: view };
}

/** How the connector's sync stands, with all the documents it reached; undefined for a connector the workspace lacks. */
export async function readConnectorSync(deps: Pick<Deps, "db">, input: ConnectorKey): Promise<SyncView | undefined> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return undefined;
  return {
    status: row.syncStatus,
    selection: row.selection,
    ...(await countDocuments(deps.db, input.workspaceId, input.connectorId)),
    startedAt: row.syncStartedAt,
    finishedAt: row.syncFinishedAt,
    errorCode: row.syncErrorCode,
  };
}
