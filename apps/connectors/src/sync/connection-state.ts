import { toPublicId } from "@agora/contracts";
import type { Tx } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { syncWorkflowId } from "../queues.ts";
import { markNeedsReconnecting, markReconnected, type ReconnectReason } from "./connection-state.repo.ts";
import type { ConnectorRow } from "./sync.repo.ts";

// #255, as Dust stops a connector whose OAuth token was revoked (connectors/src/lib/temporal_monitoring.ts, commit
// d875b06de1f2a7363c913e5f72f34aac367aaa34) and resumes it when the Owner gives it a new connection: a credential that
// stopped working puts the connector in "needs reconnecting", and its sync waits, with its work list and its documents
// as they are, until an Owner reconnects the Connection. Nothing leaves the index meanwhile.

/** A connector's sync stops for a reconnection, or goes on: an Owner reconnected it since the batch read it. */
type Paused = "paused" | "reconnected";

/**
 * The batch that read `row` found its credential no longer works, for `reason`: the connector needs reconnecting,
 * unless an Owner reconnected it since. One log line per change of state, with ids and the reason (ADR-0014).
 */
export async function needReconnecting(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  row: ConnectorRow,
  reason: ReconnectReason,
): Promise<Paused> {
  const marked = await markNeedsReconnecting(deps.db, row.workspaceId, row.id, {
    reason,
    seen: row.reconnections,
    now: deps.clock.now(),
  });
  if (marked === "marked") {
    deps.logger.info("connection needs reconnecting", {
      workspaceId: toPublicId("workspace", row.workspaceId),
      connectionId: toPublicId("connection", row.id),
      provider: row.provider,
      reason,
      ...(row.syncId === null ? {} : { syncId: syncWorkflowId(row.syncId) }),
    });
  }
  return marked === "reconnected" ? "reconnected" : "paused";
}

/**
 * What a step of a sync that is not a batch of its work list says once the connector's credential no longer works (a
 * cycle's look at Notion or at Drive's changes, a sweep's batch, the take of Drive's cursors): the connector needs
 * reconnecting, and the workflow waits for the reconnection. An Owner who reconnected it since the step read the
 * connector has sent the reconnection's signal already, which ends the wait at once.
 */
export async function pausedFor(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  row: ConnectorRow,
  reason: ReconnectReason,
): Promise<"paused"> {
  await needReconnecting(deps, row, reason);
  return "paused";
}

/**
 * An Owner reconnected the Connection: its connector is authorized again, and its sync, if one waits, goes on from its
 * work list. `not_found` for a connector the workspace does not have. `startOver`, in the transaction that marks it,
 * puts a new sync in place of the one waiting, which then finds itself superseded; its id, when it did.
 */
export async function reconnectConnector(
  deps: Pick<Deps, "db" | "logger" | "syncResumer">,
  input: { workspaceId: string; connectorId: string },
  startOver?: (tx: Tx, row: ConnectorRow) => Promise<string | undefined>,
): Promise<{ ok: true; newSyncId?: string | undefined } | { ok: false; error: { code: "not_found" } }> {
  const marked = await deps.db.transaction(async (tx) => {
    const row = await markReconnected(tx, input.workspaceId, input.connectorId);
    return row && { row, newSyncId: await startOver?.(tx, row) };
  });
  if (!marked) return { ok: false, error: { code: "not_found" } };
  const { row, newSyncId } = marked;
  deps.logger.info("connection reconnected", {
    workspaceId: toPublicId("workspace", row.workspaceId),
    connectionId: toPublicId("connection", row.id),
    provider: row.provider,
    ...(row.syncId === null ? {} : { syncId: syncWorkflowId(row.syncId) }),
    ...(newSyncId === undefined ? {} : { newSyncId: syncWorkflowId(newSyncId) }),
  });
  if (row.syncId !== null) await deps.syncResumer.resume({ syncId: row.syncId });
  return { ok: true, newSyncId };
}
