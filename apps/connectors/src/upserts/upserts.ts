import { CoreContract, fromPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Tx } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import type { CoreFailureCode, CoreUpsertRequest } from "../ports/core-client.ts";
import {
  findLatestUpsertOfDocument,
  findUpsert,
  finishUpsert,
  insertUpsert,
  nextCoreVersion,
  recordAttempt,
} from "./upserts.repo.ts";

// The upsert queue (#244, DEC-053): a document is written to the object storage, and only its reference travels
// through Temporal to the call to the Core.

/** How a document's trip to the Core ended: kept whole, cut at the Core's ceiling, or failed for a reason. */
type UpsertStatus = "queued" | "indexed" | "truncated" | "failed";

/** Why an upsert failed, by code: the Core's reasons and the queue's own. */
type UpsertFailureCode = CoreFailureCode | "upsert_not_found" | "payload_missing" | "payload_invalid";

/**
 * #288: the failure code of an upsert the Core refused because it already applied a newer write of the document. The
 * row ends `failed` with it, but it is no failure of the document: the counts take the newer write the Core accepted in
 * its place (#337).
 */
const SUPERSEDED = "superseded";

/**
 * An upsert that just reached its end, for the metrics (#244, observability): never its text nor its title. A
 * superseded one (#288) is counted apart from the failed ones.
 */
export type FinishedUpsert = {
  status: Exclude<UpsertStatus, "queued"> | typeof SUPERSEDED;
  attempts: number;
  queueMs: number;
};

type Sent =
  | {
      ok: true;
      value: { status: "indexed" | "truncated"; textBytes: number } | { status: typeof SUPERSEDED };
      finished?: FinishedUpsert;
    }
  | { ok: false; error: { code: UpsertFailureCode | "launch_failed"; retryable: boolean } };

/** ADR-0013: in the database the Core's data source has no prefix. The contract's pattern already checked it. */
const bareDataSourceId = (publicId: string): string => publicId.slice("datasource_".length);

function workspaceOf(request: CoreUpsertRequest): string {
  const workspaceId = fromPublicId("workspace", request.workspace_id);
  // The contract's pattern accepts only a workspace id, so this is a bug, not an input to answer.
  if (workspaceId === undefined) throw new Error("The upsert request carries no workspace id");
  return workspaceId;
}

/**
 * Puts a document on the queue: its payload in the object storage, its row, and its workflow. The payload is written
 * first, so a workflow never looks for one that is not there yet. `alongside` writes, in the same transaction as the
 * upsert's row, the row of what the document came from (an uploaded file, #246), before the workflow starts. `textCut`
 * says a sync cut the text at the ceiling (#337).
 *
 * #288: every upsert goes with a version. A sync gives the one it took when its read of the source began; any other
 * caller (an uploaded file, the API) gets one now. The payload keeps it, so each attempt sends the same.
 */
export async function enqueueUpsert(
  deps: Deps,
  request: CoreUpsertRequest,
  options: { textCut?: boolean; alongside?: (tx: Tx, upsertId: string) => Promise<void> } = {},
): Promise<{ upsertId: string }> {
  const workspaceId = workspaceOf(request);
  const versioned = { ...request, version: request.version ?? (await nextCoreVersion(deps.db)) };
  const now = deps.clock.now();
  const upsertId = uuidv7(now);
  const payloadKey = `upserts/${workspaceId}/${upsertId}.json`;
  await deps.blobs.put(payloadKey, JSON.stringify(versioned));
  await deps.db.transaction(async (tx) => {
    await insertUpsert(tx, {
      id: upsertId,
      workspaceId,
      dataSourceId: bareDataSourceId(request.data_source_id),
      documentId: request.document_id,
      payloadKey,
      status: "queued",
      textCut: options.textCut,
      version: versioned.version,
      createdAt: now,
    });
    await options.alongside?.(tx, upsertId);
  });
  try {
    await deps.launcher.launch({ upsertId, workspaceId, retry: deps.upsertRetry });
  } catch (error) {
    // Without its workflow the upsert would stay queued for good; the caller gets the error and puts it again.
    const finished = await finishUpsert(deps.db, workspaceId, upsertId, {
      status: "failed",
      failureCode: "launch_failed",
      finishedAt: deps.clock.now(),
    });
    if (finished) deps.recordUpsertEnd({ status: "failed", attempts: finished.attempts, queueMs: queueMs(finished) });
    throw error;
  }
  return { upsertId };
}

/**
 * One attempt to take an upsert to the Core. Idempotent: an upsert already at its end answers what it recorded, and
 * the Core's own idempotency (the text's hash, ADR-0042) covers an attempt whose answer was lost.
 */
export async function sendUpsert(
  deps: Deps,
  input: { workspaceId: string; upsertId: string; attempt: number },
): Promise<Sent> {
  const row = await findUpsert(deps.db, input.workspaceId, input.upsertId);
  if (!row) return { ok: false, error: { code: "upsert_not_found", retryable: false } };
  if (row.status === "indexed" || row.status === "truncated") {
    return { ok: true, value: { status: row.status, textBytes: row.textBytes ?? 0 } };
  }
  if (row.status === "failed") {
    // An attempt that recorded the Core's answer and was tried again answers the same.
    if (row.failureCode === SUPERSEDED) return { ok: true, value: { status: SUPERSEDED } };
    // Only the workflow's end and a lost launch fail an upsert, and neither comes back on another attempt.
    return { ok: false, error: { code: "launch_failed", retryable: false } };
  }
  await recordAttempt(deps.db, input.workspaceId, input.upsertId, input.attempt);

  const payload = await deps.blobs.get(row.payloadKey);
  if (payload === undefined) return { ok: false, error: { code: "payload_missing", retryable: false } };
  const request = CoreContract.UpsertDocumentRequest.safeParse(parseJson(payload));
  if (!request.success) return { ok: false, error: { code: "payload_invalid", retryable: false } };

  const sent = await deps.core.upsertDocument(request.data);
  if (!sent.ok)
    return { ok: false, error: { code: sent.error.code, retryable: sent.error.code === "core_unavailable" } };
  if (sent.value.superseded) {
    // #288: already past this version; the newer write's own upsert, or its removal, says what the Core holds.
    const finished = await finishUpsert(deps.db, input.workspaceId, input.upsertId, {
      status: "failed",
      failureCode: SUPERSEDED,
      finishedAt: deps.clock.now(),
    });
    const value = { status: SUPERSEDED } as const;
    if (!finished) return { ok: true, value };
    return { ok: true, value, finished: { status: SUPERSEDED, attempts: input.attempt, queueMs: queueMs(finished) } };
  }

  const status = sent.value.truncated ? "truncated" : "indexed";
  const finishedAt = deps.clock.now();
  const finished = await finishUpsert(deps.db, input.workspaceId, input.upsertId, {
    status,
    textBytes: sent.value.textBytes,
    attempts: input.attempt,
    finishedAt,
  });
  const value = { status, textBytes: sent.value.textBytes } as const;
  if (!finished) return { ok: true, value };
  return { ok: true, value, finished: { status, attempts: input.attempt, queueMs: queueMs(finished) } };
}

/** The upsert ends failed with its reason, once; undefined when it had ended before. */
export async function failUpsert(
  deps: Deps,
  input: { workspaceId: string; upsertId: string; failureCode: string },
): Promise<FinishedUpsert | undefined> {
  const finished = await finishUpsert(deps.db, input.workspaceId, input.upsertId, {
    status: "failed",
    failureCode: input.failureCode,
    finishedAt: deps.clock.now(),
  });
  return finished && { status: "failed", attempts: finished.attempts, queueMs: queueMs(finished) };
}

/**
 * #254: the request of the upsert `upsertId`, as it went on the queue, unless the Core refused it or its payload is
 * gone: a document of the same version goes again with other parents, and the Core, finding the same text, embeds
 * nothing again (ADR-0042).
 */
export async function payloadOfUpsert(
  deps: Pick<Deps, "db" | "blobs">,
  workspaceId: string,
  upsertId: string,
): Promise<CoreUpsertRequest | undefined> {
  const row = await findUpsert(deps.db, workspaceId, upsertId);
  if (row === undefined || row.status === "failed") return undefined;
  const payload = await deps.blobs.get(row.payloadKey);
  if (payload === undefined) return undefined;
  const request = CoreContract.UpsertDocumentRequest.safeParse(parseJson(payload));
  return request.success ? request.data : undefined;
}

/** What the queue knows of a document's last trip to the Core, in its workspace only. */
export async function getDocumentUpsert(
  deps: Pick<Deps, "db">,
  input: { workspaceId: string; dataSourceId: string; documentId: string },
) {
  const row = await findLatestUpsertOfDocument(deps.db, input.workspaceId, {
    dataSourceId: bareDataSourceId(input.dataSourceId),
    documentId: input.documentId,
  });
  if (!row) return undefined;
  return {
    status: row.status,
    textBytes: row.textBytes,
    attempts: row.attempts,
    failureCode: row.failureCode,
  };
}

const queueMs = (row: { createdAt: Date; finishedAt: Date | null }): number =>
  Math.max(0, (row.finishedAt ?? row.createdAt).getTime() - row.createdAt.getTime());

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
