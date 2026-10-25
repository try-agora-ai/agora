import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { isRootNow } from "../notion/read.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import { syncWorkflowId } from "../queues.ts";
import { needReconnecting } from "./connection-state.ts";
import { notionOf, type Root, readRoots, type SourceUnavailable } from "./connector-roots.ts";
import { type ConnectorKey, type NotFound, readConnectorSync, type SyncView } from "./connectors.ts";
import { queueDriveNodes } from "./drive.repo.ts";
import { finishDriveSync } from "./drive-sync.ts";
import { storedRoots } from "./notion-roots.repo.ts";
import { finishNotionSync } from "./notion-sync.ts";
import { type ConnectorRow, findConnector, queueNodes, startConnectorSync } from "./sync.repo.ts";
import { ConnectorMoved } from "./watched-api.ts";

// #251, #253, #318: the Owner's selection of a connector's roots, checked against the source, and the sync it starts.
// As in connectors.ts, every read and write is limited to the workspace the API names.

type RootNotFound = { code: "root_not_found" };

// #318: a selection of at most this many roots asks Notion for each of them, two calls of about a third of a second
// each in the common case; a larger one follows the whole search, as the roots' read does.
const MAX_ROOTS_CHECKED_ONE_BY_ONE = 50;

/**
 * The kind of each root of the selection, checked to be a root the integration sees now; `root_not_found` when one is
 * not. For Notion (#318), a root must be among the roots kept, and each one, already selected or not, is asked of
 * Notion: since the last read it may have been unshared, put in the trash or moved under another page. A connector
 * whose roots were never read, or that needs reconnecting, or a selection of many roots, follows the whole search
 * instead.
 */
async function selectedKinds(
  deps: Deps,
  row: ConnectorRow,
  rootIds: string[],
): Promise<{ ok: true; value: Map<string, Root["kind"]> } | { ok: false; error: SourceUnavailable | RootNotFound }> {
  const checkOneByOne =
    row.provider === "notion" &&
    row.rootsReadAt !== null &&
    row.connectionState === "authorized" &&
    rootIds.length <= MAX_ROOTS_CHECKED_ONE_BY_ONE;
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
    for (const nodeId of rootIds) {
      const kind = known.get(nodeId) === "database" ? "database" : "page";
      if (!(await isRootNow(notion.value, { nodeId, kind }))) return { ok: false, error: { code: "root_not_found" } };
    }
  } catch (error) {
    if (error instanceof ConnectorMoved) return { ok: false, error: { code: "source_unavailable" } };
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
