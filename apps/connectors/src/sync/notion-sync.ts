import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { childParents } from "../notion/parents.ts";
import { readDatabase, readPage } from "../notion/read.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { cutSections, MAX_TEXT_BYTES } from "../text/ceiling.ts";
import { enqueueUpsert } from "../upserts/upserts.ts";
import {
  type ConnectorRow,
  countDocuments,
  findConnector,
  finishConnectorSync,
  markNodeDone,
  markNodeFailed,
  type NotionNodeRow,
  pendingNodes,
  queueNodes,
} from "./sync.repo.ts";

// #251: the initial load of a Notion connector, one batch of its work list at a time. A node is read from Notion, its
// document goes on the upsert queue (#244) with its text cut at the ceiling, and the pages and databases found under
// it join the work list with their parents, in the transaction that records the upsert.

// Nodes per activity: the activity's time is about this many pages read within Notion's limit of requests.
const BATCH_SIZE = 10;

type SyncFailure = { code: string; retryable: boolean };

/**
 * Notion's API with the access token of the connector's credential, read from the vault for each batch: the vault
 * renews it, and nothing of it is kept. `credential_invalid` is the vault's answer for a credential the provider no
 * longer takes, or one that is gone.
 */
export async function notionFor(
  deps: Pick<Deps, "vault" | "notion">,
  row: ConnectorRow,
): Promise<{ ok: true; value: NotionApi } | { ok: false; error: SyncFailure }> {
  const token = await deps.vault.accessToken(row.workspaceId, row.credentialId);
  if (token.ok) return { ok: true, value: deps.notion(token.value) };
  if (token.error.code === "vault_unavailable")
    return { ok: false, error: { code: "vault_unavailable", retryable: true } };
  return { ok: false, error: { code: "credential_invalid", retryable: false } };
}

/** Reads one node and puts its document on the queue, with what was found under it on the work list. */
async function syncNode(deps: Deps, row: ConnectorRow, notion: NotionApi, node: NotionNodeRow): Promise<void> {
  const read =
    node.kind === "page"
      ? await readPage(notion, node.nodeId, node.parents)
      : await readDatabase(notion, node.nodeId, node.parents);
  // D2 of epic #2: about 2 MB of text per document; what passes is cut here, as for a file (ADR-0046).
  const { sections, cut } = cutSections(read.document.sections, MAX_TEXT_BYTES);
  const found = read.found.flatMap((child) => {
    const parents = childParents(child.nodeId, node.parents);
    return parents === undefined ? [] : [{ ...child, parents }];
  });
  const now = deps.clock.now();
  await enqueueUpsert(
    deps,
    {
      ...read.document,
      sections,
      workspace_id: toPublicId("workspace", row.workspaceId),
      data_source_id: toPublicId("dataSource", row.dataSourceId),
    },
    async (tx, upsertId) => {
      await markNodeDone(tx, row.workspaceId, node.id, { upsertId, textCut: cut });
      await queueNodes(tx, row.workspaceId, row.id, { syncId: node.syncId, now, ids: () => uuidv7(now), items: found });
    },
  );
}

/**
 * One batch of the sync's work list. `done` when nothing is left, `superseded` when a newer selection started another
 * sync, which goes on from there. A node Notion does not give (gone, in the trash, unshared) is left out as failed; a
 * token Notion refuses stops the sync; Notion down or still rate limiting is for another attempt.
 */
export async function syncNotionBatch(
  deps: Deps,
  input: SyncWorkflowInput,
): Promise<{ ok: true; value: "more" | "done" | "superseded" } | { ok: false; error: SyncFailure }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row || row.syncId !== input.syncId) return { ok: true, value: "superseded" };
  const nodes = await pendingNodes(deps.db, input.workspaceId, input.connectorId, input.syncId, BATCH_SIZE);
  if (nodes.length === 0) return { ok: true, value: "done" };
  const notion = await notionFor(deps, row);
  if (!notion.ok) return notion;
  for (const node of nodes) {
    try {
      await syncNode(deps, row, notion.value, node);
    } catch (error) {
      if (!(error instanceof NotionApiError)) throw error;
      if (error.code === "not_found") {
        await markNodeFailed(deps.db, input.workspaceId, node.id, "notion_not_found");
        continue;
      }
      if (error.code === "unauthorized") return { ok: false, error: { code: "notion_unauthorized", retryable: false } };
      return { ok: false, error: { code: `notion_${error.code}`, retryable: true } };
    }
  }
  return { ok: true, value: "more" };
}

/**
 * The sync ends, synced or with the code of why it stopped, once; a sync a newer one replaced changes nothing. One log
 * line per end, with the counts and the time it took: ids and numbers only (ADR-0014).
 */
export async function finishNotionSync(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  input: SyncWorkflowInput & { errorCode: string | null },
): Promise<void> {
  const now = deps.clock.now();
  const finished = await finishConnectorSync(deps.db, input.workspaceId, input.connectorId, {
    syncId: input.syncId,
    errorCode: input.errorCode,
    now,
  });
  if (!finished) return;
  const counts = await countDocuments(deps.db, input.workspaceId, input.connectorId, { syncId: input.syncId });
  deps.logger.info("notion sync finished", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(input.syncId),
    outcome: input.errorCode ?? "synced",
    indexed: counts.documents,
    truncated: counts.truncated,
    failed: counts.failed,
    durationMs: finished.syncStartedAt === null ? 0 : now.getTime() - finished.syncStartedAt.getTime(),
  });
}
