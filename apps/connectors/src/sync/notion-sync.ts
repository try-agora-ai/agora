import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Tx } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { childParents } from "../notion/parents.ts";
import { readDatabase, readPage } from "../notion/read.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { cutSections, MAX_TEXT_BYTES } from "../text/ceiling.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import { enqueueUpsert } from "../upserts/upserts.ts";
import { needReconnecting } from "./connection-state.ts";
import {
  type ConnectorRow,
  countDocuments,
  countQueuedUpserts,
  findConnector,
  finishConnectorSync,
  lockSyncOwner,
  markNodeDone,
  markNodeFailed,
  type NotionNodeRow,
  pendingNodes,
  queueNodes,
} from "./sync.repo.ts";
import { ConnectorMoved, ownerCheck, type ReadOwner, syncRead, watched } from "./watched-api.ts";

// #251: the initial load of a Notion connector, one batch of its work list at a time. A node is read from Notion and
// its document goes on the upsert queue (#244) with its text cut at the ceiling. Once the queue took it, the node is
// done and the pages and databases found under it join the work list with their parents, in one transaction that
// holds the sync as the connector's: a batch of a sync a newer selection replaced writes nothing, and the newer sync
// reads again what the older one had not finished.

// Nodes per activity: the activity's time is about this many pages read within Notion's limit of requests.
const BATCH_SIZE = 10;

export type SyncFailure = { code: string; retryable: boolean };

/**
 * What a call to Notion that failed means for the sync: still rate limited, the wait Notion asked for, for the workflow
 * to sleep; a token refused, or a table cut with no way to read the rest, the sync's end; anything else, Notion down,
 * worth another attempt. A missing object is the caller's to decide.
 */
export function notionInterruption(
  error: NotionApiError,
): { ok: true; value: { waitMs: number } } | { ok: false; error: SyncFailure } {
  if (error.code === "rate_limited" && error.retryAfterMs !== undefined) {
    return { ok: true, value: { waitMs: error.retryAfterMs } };
  }
  if (error.code === "unauthorized" || error.code === "query_incomplete") {
    return { ok: false, error: { code: `notion_${error.code}`, retryable: false } };
  }
  return { ok: false, error: { code: `notion_${error.code}`, retryable: true } };
}

/**
 * Notion's API with the access token of the connector's credential, read from the vault for each batch: the vault
 * renews it, and nothing of it is kept. Each call, and each request the client sends for it, waits for the connector to
 * say the read is still `owner`'s, and throws `ConnectorMoved` otherwise (#316). `credential_invalid` is the vault's answer for a credential the provider no longer
 * takes, or one that is gone.
 */
export async function notionFor(
  deps: Pick<Deps, "db" | "vault" | "notion">,
  row: ConnectorRow,
  owner: ReadOwner,
): Promise<{ ok: true; value: NotionApi } | { ok: false; error: SyncFailure }> {
  const token = await deps.vault.accessToken(row.workspaceId, row.credentialId);
  if (token.ok) {
    const check = ownerCheck(deps, owner);
    return { ok: true, value: watched(check, deps.notion(token.value, check)) };
  }
  if (token.error.code === "vault_unavailable")
    return { ok: false, error: { code: "vault_unavailable", retryable: true } };
  return { ok: false, error: { code: "credential_invalid", retryable: false } };
}

/**
 * What a batch says to the workflow: go on, the work list is empty, a newer sync took over, wait first, or wait for an
 * Owner to reconnect the Connection (#255).
 */
type BatchOutcome = "more" | "done" | "superseded" | "paused" | { waitMs: number };

/** Writes in a transaction that holds the sync as the connector's; false, with nothing written, when it is not. */
async function asOwner(deps: Pick<Deps, "db">, node: NotionNodeRow, write: (tx: Tx) => Promise<void>) {
  return deps.db.transaction(async (tx) => {
    if (!(await lockSyncOwner(tx, node.workspaceId, node.connectorId, node.syncId))) return false;
    await write(tx);
    return true;
  });
}

/**
 * Reads one node and puts its document on the queue, with what was found under it on the work list; `superseded` when
 * a newer sync took the connector meanwhile.
 */
async function syncNode(
  deps: Deps,
  row: ConnectorRow,
  notion: NotionApi,
  node: NotionNodeRow,
): Promise<"done" | "superseded"> {
  // #252: before the read, so an edit Notion stamps with the same minute as the read is read again by a cycle.
  const readAt = deps.clock.now();
  // #288: before the read too. A removal asked after this point has a higher version and wins in the Core, whichever
  // arrives first; a removal asked before it loses to this read, which saw the page as it is after it.
  const version = await nextCoreVersion(deps.db);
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
  // A document of a sync already replaced is not sent: the newer one reads it again if it still is selected.
  const current = await findConnector(deps.db, row.workspaceId, row.id);
  if (current?.syncId !== node.syncId) return "superseded";
  // The queue's launch fails before the node is done, so the batch's next attempt reads it again.
  const { upsertId } = await enqueueUpsert(
    deps,
    {
      ...read.document,
      sections,
      version,
      workspace_id: toPublicId("workspace", row.workspaceId),
      data_source_id: toPublicId("dataSource", row.dataSourceId),
    },
    { textCut: cut },
  );
  const now = deps.clock.now();
  const owned = await asOwner(deps, node, async (tx) => {
    await markNodeDone(tx, row.workspaceId, node, { upsertId, textCut: cut, readAt });
    await queueNodes(tx, row.workspaceId, row.id, { syncId: node.syncId, now, ids: () => uuidv7(now), items: found });
  });
  return owned ? "done" : "superseded";
}

/**
 * One batch of the sync's work list. `done` when nothing is left, `superseded` when a newer selection started another
 * sync, which goes on from there. A node Notion does not give (gone, in the trash, unshared) is left out as failed; a
 * credential the vault no longer gives, or a token Notion refuses, puts the connector in "needs reconnecting" and the
 * batch says `paused` (#255), with the rest of the work list where it is; a table Notion cut with no way to read the
 * rest stops the sync; still rate limited, the batch hands the wait Notion asked for to the workflow; Notion down is for
 * another attempt.
 */
export async function syncNotionBatch(
  deps: Deps,
  input: SyncWorkflowInput,
): Promise<{ ok: true; value: BatchOutcome } | { ok: false; error: SyncFailure }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row || row.syncId !== input.syncId) return { ok: true, value: "superseded" };
  const nodes = await pendingNodes(deps.db, input.workspaceId, input.connectorId, input.syncId, BATCH_SIZE);
  if (nodes.length === 0) return { ok: true, value: "done" };
  // Until an Owner reconnects, the batch does not ask the vault again for a credential it knows does not work.
  if (row.connectionState === "needs_reconnecting") return { ok: true, value: "paused" };
  const notion = await notionFor(deps, row, syncRead(input));
  if (!notion.ok) {
    if (notion.error.code !== "credential_invalid") return notion;
    return { ok: true, value: await pauseFor(deps, row, "credential_invalid") };
  }
  for (const node of nodes) {
    try {
      if ((await syncNode(deps, row, notion.value, node)) === "superseded") return { ok: true, value: "superseded" };
    } catch (error) {
      if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
      if (!(error instanceof NotionApiError)) throw error;
      if (error.code === "not_found") {
        const owned = await asOwner(deps, node, (tx) =>
          markNodeFailed(tx, input.workspaceId, node, "notion_not_found"),
        );
        if (!owned) return { ok: true, value: "superseded" };
        continue;
      }
      if (error.code === "unauthorized") return { ok: true, value: await pauseFor(deps, row, "provider_unauthorized") };
      return notionInterruption(error);
    }
  }
  return { ok: true, value: "more" };
}

/** The connector needs reconnecting, so the sync waits; or an Owner reconnected it since, and the batch goes on. */
async function pauseFor(
  deps: Deps,
  row: ConnectorRow,
  reason: "credential_invalid" | "provider_unauthorized",
): Promise<"paused" | "more"> {
  return (await needReconnecting(deps, row, reason)) === "paused" ? "paused" : "more";
}

/**
 * How many of the documents the sync put on the queue the Core has not answered yet; `superseded` once a newer sync
 * took the connector, whose own end is the one that counts.
 */
export async function queuedSyncUpserts(
  deps: Pick<Deps, "db">,
  input: SyncWorkflowInput,
): Promise<number | "superseded"> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (row?.syncId !== input.syncId) return "superseded";
  return countQueuedUpserts(deps.db, input.workspaceId, input.connectorId, input.syncId);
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
