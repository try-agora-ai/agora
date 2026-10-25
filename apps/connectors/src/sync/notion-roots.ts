import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { listRoots } from "../notion/read.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import type { RootsReadInput } from "../ports/sync-launcher.ts";
import { rootsReadWorkflowId } from "../queues.ts";
import { needReconnecting, reconnectConnector } from "./connection-state.ts";
import { claimRootsRead, failRootsRead, replaceRoots } from "./notion-roots.repo.ts";
import { notionFor, notionInterruption, type SyncFailure } from "./notion-sync.ts";
import { findConnector } from "./sync.repo.ts";
import { ConnectorMoved } from "./watched-api.ts";

// #318: the roots of a Notion connector are read in the background, by a workflow of their own, and kept in the
// Connectors' database: the dialog lists them from there instead of following Notion's search, which takes a call per
// hundred pages, on each opening. A read starts when the connector is created, when an Owner asks for a refresh, after
// each sweep of its sync, and when the dialog finds none kept.

type ConnectorKey = { workspaceId: string; connectorId: string };

/**
 * Starts a read of the connector's roots, or joins the one under way. A launch that fails ends the read, so the
 * connector does not show one under way for good, and the caller gets the error.
 */
export async function requestRootsRead(deps: Pick<Deps, "db" | "clock" | "rootsReader">, key: ConnectorKey) {
  const readId = await claimRootsRead(deps.db, key.workspaceId, key.connectorId, uuidv7(deps.clock.now()));
  if (readId === undefined) return;
  try {
    await deps.rootsReader.read({ ...key, readId });
  } catch (error) {
    await failRootsRead(deps.db, key.workspaceId, key.connectorId, { readId, errorCode: "launch_failed" });
    throw error;
  }
}

/**
 * One read of the connector's roots, Notion's search followed to its end, and the roots kept in place of the ones
 * before. `superseded` for a read that is no longer the connector's; a credential the vault no longer gives, or a token
 * Notion refuses, puts the connector in "needs reconnecting" and stops the read; still rate limited, the wait Notion
 * asked for goes to the workflow, which reads again after it; Notion down is for another attempt. A connector that
 * needed reconnecting and reads Notion again has a credential that works (#255): it is authorized again.
 */
export async function readNotionRoots(
  deps: Deps,
  input: RootsReadInput,
): Promise<{ ok: true; value: "done" | "superseded" | { waitMs: number } } | { ok: false; error: SyncFailure }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (row?.rootsReadId !== input.readId) return { ok: true, value: "superseded" };
  const notion = await notionFor(deps, row, {
    workspaceId: input.workspaceId,
    connectorId: input.connectorId,
    still: (now) => now.rootsReadId === input.readId,
  });
  if (!notion.ok) {
    if (notion.error.code === "credential_invalid") await needReconnecting(deps, row, "credential_invalid");
    return notion;
  }
  const startedAt = deps.clock.now();
  let roots: Awaited<ReturnType<typeof listRoots>>;
  try {
    roots = await listRoots(notion.value);
  } catch (error) {
    if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
    if (!(error instanceof NotionApiError)) throw error;
    if (error.code === "unauthorized") await needReconnecting(deps, row, "provider_unauthorized");
    return notionInterruption(error);
  }
  const now = deps.clock.now();
  const replaced = await replaceRoots(deps.db, input.workspaceId, input.connectorId, {
    readId: input.readId,
    roots,
    startedAt,
    ids: () => uuidv7(now),
  });
  if (!replaced) return { ok: true, value: "superseded" };
  if (row.connectionState === "needs_reconnecting") await reconnectConnector(deps, input);
  // ADR-0014: ids, a count and a duration; the roots' titles stay out.
  deps.logger.info("notion roots read", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    readId: rootsReadWorkflowId(input.readId),
    roots: roots.length,
    durationMs: deps.clock.now().getTime() - startedAt.getTime(),
  });
  return { ok: true, value: "done" };
}

/** The read stopped for `errorCode`: the roots kept stay as they were, and the next listing or refresh reads again. */
export async function failNotionRootsRead(
  deps: Pick<Deps, "db" | "logger">,
  input: RootsReadInput & { errorCode: string },
): Promise<void> {
  await failRootsRead(deps.db, input.workspaceId, input.connectorId, input);
  deps.logger.warn("notion roots read failed", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    readId: rootsReadWorkflowId(input.readId),
    code: input.errorCode,
  });
}
