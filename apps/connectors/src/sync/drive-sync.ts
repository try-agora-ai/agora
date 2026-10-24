import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Tx } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { type FileRead, type FoundNode, readFile, readFolder } from "../drive/read.ts";
import { childParents } from "../notion/parents.ts";
import { type DriveApi, DriveApiError } from "../ports/drive-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { cutSections, MAX_TEXT_BYTES } from "../text/ceiling.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import { enqueueUpsert, payloadOfUpsert } from "../upserts/upserts.ts";
import { needReconnecting } from "./connection-state.ts";
import {
  countDriveDocuments,
  countQueuedDriveUpserts,
  type DriveNodeRow,
  markDriveNodeDone,
  markDriveNodeFailed,
  markDriveNodeSkipped,
  pendingDriveNodes,
  queueDriveNodes,
} from "./drive.repo.ts";
import { type ConnectorRow, findConnector, finishConnectorSync, lockSyncOwner } from "./sync.repo.ts";
import { ConnectorMoved, ownerCheck, type ReadOwner, syncRead, watched } from "./watched-api.ts";

// #253: the initial load of a Google Drive connector, one batch of its work list at a time, as Notion's (ADR-0049). A
// shared drive or a folder is read with what it holds, and a file with its text; its document goes on the upsert
// queue (#244) with its text cut at the ceiling. Once the queue took it, the node is done and what was found in a
// folder joins the work list with its parents, the skipped files with their reason, in one transaction that holds
// the sync as the connector's: a batch of a sync a newer selection replaced writes nothing.

// Nodes per activity: a file may be 50 MB to download and send to the Core, a folder thousands of items to list.
const BATCH_SIZE = 10;

export type SyncFailure = { code: string; retryable: boolean };

/** A step of the sync, as the workflow reads it: ids and numbers only. */
export type Step<T> = { ok: true; value: T } | { ok: false; error: SyncFailure };

/** The ids of a sync in its log lines (ADR-0014). */
export const syncLogFields = (sync: SyncWorkflowInput) => ({
  workspaceId: toPublicId("workspace", sync.workspaceId),
  connectionId: toPublicId("connection", sync.connectorId),
  syncId: syncWorkflowId(sync.syncId),
});

/** #254: the connector, while `syncId` is its sync; undefined once a newer selection replaced it. */
export async function ownedConnector(
  deps: Pick<Deps, "db">,
  input: SyncWorkflowInput,
): Promise<ConnectorRow | undefined> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  return row?.syncId === input.syncId ? row : undefined;
}

/**
 * What a call to Drive that failed means for the sync: still rate limited, the wait Google asked for, for the workflow
 * to sleep; a token refused, a list Google did not search to its end, one it refused for want of membership in a
 * shared drive past its first page, or a page token of the changes it no longer takes, the same on another attempt, so
 * the sync's end rather than synced without what it could not see; anything else, Google down, worth another attempt.
 * A missing file is the caller's to decide.
 */
export function driveInterruption(
  error: DriveApiError,
): { ok: true; value: { waitMs: number } } | { ok: false; error: SyncFailure } {
  if (error.code === "rate_limited" && error.retryAfterMs !== undefined) {
    return { ok: true, value: { waitMs: error.retryAfterMs } };
  }
  const final = ["unauthorized", "incomplete_search", "membership_required", "cursor_invalid"].includes(error.code);
  return { ok: false, error: { code: `drive_${error.code}`, retryable: !final } };
}

/**
 * Drive's API with the access token of the connector's credential, read from the vault for each batch: the vault
 * renews it, and nothing of it is kept. Each call, and each request the client sends for it, waits for the connector to
 * say the read is still `owner`'s, and throws `ConnectorMoved` otherwise (#316). `credential_invalid` is the vault's answer for a credential Google no longer takes,
 * or one that is gone.
 */
export async function driveFor(
  deps: Pick<Deps, "db" | "vault" | "drive">,
  row: ConnectorRow,
  owner: ReadOwner,
): Promise<{ ok: true; value: DriveApi } | { ok: false; error: SyncFailure }> {
  const token = await deps.vault.accessToken(row.workspaceId, row.credentialId);
  if (token.ok) {
    const check = ownerCheck(deps, owner);
    return { ok: true, value: watched(check, deps.drive(token.value, check)) };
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
export async function asOwner(
  deps: Pick<Deps, "db">,
  sync: { workspaceId: string; connectorId: string; syncId: string },
  write: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  return deps.db.transaction(async (tx) => {
    if (!(await lockSyncOwner(tx, sync.workspaceId, sync.connectorId, sync.syncId))) return false;
    await write(tx);
    return true;
  });
}

/**
 * A file node's text, or why there is none. #254: a file Drive still has at the version the sync took to the Core
 * last is taken again from that upsert's payload, with its parents now: a file moved inside the selection is not
 * downloaded nor exported again, and the Core, finding the same text, embeds nothing again (ADR-0042).
 */
async function readFileNode(
  deps: Deps,
  row: ConnectorRow,
  drive: DriveApi,
  node: DriveNodeRow,
): Promise<Exclude<FileRead, { unchanged: true }>> {
  const target = { workspaceId: row.workspaceId, nodeId: node.nodeId, parents: node.parents };
  const read = await readFile(deps, drive, { ...target, version: node.upsertId === null ? null : node.modifiedTime });
  if (!("unchanged" in read)) return read;
  const last = node.upsertId === null ? undefined : await payloadOfUpsert(deps, row.workspaceId, node.upsertId);
  if (last === undefined) {
    const again = await readFile(deps, drive, target);
    if ("unchanged" in again) throw new Error("A file read without a version came back unchanged");
    return again;
  }
  const { workspace_id: _workspace, data_source_id: _dataSource, ...kept } = last;
  return {
    ok: true,
    document: { ...kept, parents: node.parents },
    cut: node.textCut,
    modifiedTime: read.modifiedTime,
  };
}

/** The found nodes with their parents under `node`; past the Core's limit of parents, the sync stops going down. */
const withParents = (found: FoundNode[], node: DriveNodeRow) =>
  found.flatMap((child) => {
    const parents = childParents(child.nodeId, node.parents);
    return parents === undefined ? [] : [{ ...child, parents }];
  });

/**
 * Reads one node and puts its document on the queue, with what was found in a folder on the work list; `superseded`
 * when a newer sync took the connector meanwhile. A file the sync does not read is skipped with the reason; one Drive
 * or the Core gives no text of fails with the code.
 */
async function syncNode(
  deps: Deps,
  row: ConnectorRow,
  drive: DriveApi,
  node: DriveNodeRow,
): Promise<"done" | "superseded" | { retry: "core_unavailable" }> {
  // #288: before the read, as for Notion (ADR-0049): a removal asked after it wins in the Core, one asked before loses.
  const version = await nextCoreVersion(deps.db);
  let document: Awaited<ReturnType<typeof readFolder>>["document"];
  let found: ReturnType<typeof withParents> = [];
  let cut = false;
  let modifiedTime: Date | null;
  if (node.kind === "file") {
    const read = await readFileNode(deps, row, drive, node);
    if (!read.ok && "skip" in read) {
      const skip = { reason: read.skip, name: read.name, modifiedTime: read.modifiedTime };
      return (await asOwner(deps, node, (tx) => markDriveNodeSkipped(tx, row.workspaceId, node, skip)))
        ? "done"
        : "superseded";
    }
    if (!read.ok) {
      if (read.failure === "core_unavailable") return { retry: "core_unavailable" };
      const failure = read.failure;
      return (await asOwner(deps, node, (tx) => markDriveNodeFailed(tx, row.workspaceId, node, failure)))
        ? "done"
        : "superseded";
    }
    document = read.document;
    cut = read.cut;
    modifiedTime = read.modifiedTime;
  } else {
    const read = await readFolder(drive, { nodeId: node.nodeId, kind: node.kind, parents: node.parents });
    document = read.document;
    found = withParents(read.found, node);
    modifiedTime = read.modifiedTime;
  }
  // D2 of epic #2: about 2 MB of text per document; what passes is cut here, as for a file (ADR-0046).
  const ceiling = cutSections(document.sections, MAX_TEXT_BYTES);
  // A document of a sync already replaced is not sent: the newer one reads it again if it still is selected.
  const current = await findConnector(deps.db, row.workspaceId, row.id);
  if (current?.syncId !== node.syncId) return "superseded";
  // The queue's launch fails before the node is done, so the batch's next attempt reads it again.
  const textCut = cut || ceiling.cut;
  const { upsertId } = await enqueueUpsert(
    deps,
    {
      ...document,
      sections: ceiling.sections,
      // After the document: one taken again from an earlier upsert's payload carries that upsert's version.
      version,
      workspace_id: toPublicId("workspace", row.workspaceId),
      data_source_id: toPublicId("dataSource", row.dataSourceId),
    },
    { textCut },
  );
  const now = deps.clock.now();
  const owned = await asOwner(deps, node, async (tx) => {
    const marked = await markDriveNodeDone(tx, row.workspaceId, node, { upsertId, textCut, modifiedTime });
    // A folder whose read no longer stands is read again, and puts what it holds on the work list with its parents then.
    if (!marked) return;
    await queueDriveNodes(tx, row.workspaceId, row.id, {
      syncId: node.syncId,
      now,
      ids: () => uuidv7(now),
      items: found,
    });
  });
  return owned ? "done" : "superseded";
}

/**
 * One batch of the sync's work list. `done` when nothing is left, `superseded` when a newer selection started another
 * sync, which goes on from there. A node Drive does not give (gone, in the trash, unshared) is left out as failed; a
 * credential the vault no longer gives, or a token Google refuses, puts the connector in "needs reconnecting" and the
 * batch says `paused` (#255), with the rest of the work list where it is; still rate limited, the batch hands the wait
 * to the workflow; Drive or the Core down is for another attempt.
 */
export async function syncDriveBatch(
  deps: Deps,
  input: SyncWorkflowInput,
): Promise<{ ok: true; value: BatchOutcome } | { ok: false; error: SyncFailure }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row || row.syncId !== input.syncId) return { ok: true, value: "superseded" };
  const nodes = await pendingDriveNodes(deps.db, input.workspaceId, input.connectorId, input.syncId, BATCH_SIZE);
  if (nodes.length === 0) return { ok: true, value: "done" };
  // Until an Owner reconnects, the batch does not ask the vault again for a credential it knows does not work.
  if (row.connectionState === "needs_reconnecting") return { ok: true, value: "paused" };
  const drive = await driveFor(deps, row, syncRead(input));
  if (!drive.ok) {
    if (drive.error.code !== "credential_invalid") return drive;
    return { ok: true, value: await pauseFor(deps, row, "credential_invalid") };
  }
  for (const node of nodes) {
    try {
      const synced = await syncNode(deps, row, drive.value, node);
      if (synced === "superseded") return { ok: true, value: "superseded" };
      if (synced !== "done") return { ok: false, error: { code: synced.retry, retryable: true } };
    } catch (error) {
      if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
      if (!(error instanceof DriveApiError)) throw error;
      if (error.code === "not_found") {
        const owned = await asOwner(deps, node, (tx) =>
          markDriveNodeFailed(tx, input.workspaceId, node, "drive_not_found"),
        );
        if (!owned) return { ok: true, value: "superseded" };
        continue;
      }
      if (error.code === "unauthorized") return { ok: true, value: await pauseFor(deps, row, "provider_unauthorized") };
      return driveInterruption(error);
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
export async function queuedDriveUpserts(
  deps: Pick<Deps, "db">,
  input: SyncWorkflowInput,
): Promise<number | "superseded"> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (row?.syncId !== input.syncId) return "superseded";
  return countQueuedDriveUpserts(deps.db, input.workspaceId, input.connectorId, input.syncId);
}

/**
 * The sync ends, synced or with the code of why it stopped, once; a sync a newer one replaced changes nothing. One log
 * line per end, with the counts, the skipped by reason and the time it took: ids and numbers only (ADR-0014).
 */
export async function finishDriveSync(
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
  const counts = await countDriveDocuments(deps.db, input.workspaceId, input.connectorId, { syncId: input.syncId });
  deps.logger.info("drive sync finished", {
    ...syncLogFields(input),
    outcome: input.errorCode ?? "synced",
    indexed: counts.documents,
    truncated: counts.truncated,
    failed: counts.failed,
    skippedUnsupportedType: counts.skipped.unsupported_type,
    skippedTooLarge: counts.skipped.too_large,
    durationMs: finished.syncStartedAt === null ? 0 : now.getTime() - finished.syncStartedAt.getTime(),
  });
}
