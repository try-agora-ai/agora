import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import {
  askDriveRemoval,
  type DriveNodeRow,
  markUnreachedDriveNodesRemoving,
  removingDriveNodes,
  settleDriveRemoval,
} from "./drive.repo.ts";
import { asOwner, ownedConnector, type Step } from "./drive-sync.ts";
import { type ConnectorRow, hasQueuedUpsert, lockConnector } from "./sync.repo.ts";

// #254: what leaves the Core of a Google Drive connector, deleted, in the trash or out of the selection, as ADR-0049 of
// #252 takes it out for Notion: asked off the queue and outside of any transaction, and settled by the Core's answer.
// A cycle (drive-cycle.ts) and the end of a load mark the nodes; the batches here take them out. #255: while the
// connector needs reconnecting, the marked nodes wait, and nothing leaves the Core; reconnected, the batches go on, and
// with another account the new sync's full read decides again what leaves.

/** Nodes per batch of removals: one call to the Core each. */
const REMOVALS_PER_BATCH = 10;

/**
 * The initial load of the sync reached all it reaches: the connector's nodes it did not reach start to leave the Core,
 * those of a root the Owner no longer selects and those a full read after a lost cursor did not find.
 */
export async function pruneDriveSync(
  deps: Pick<Deps, "db" | "clock">,
  input: SyncWorkflowInput,
): Promise<"superseded" | { removing: number }> {
  let removing = 0;
  const now = deps.clock.now();
  const owned = await asOwner(deps, input, async (tx) => {
    removing = await markUnreachedDriveNodesRemoving(tx, input.workspaceId, input.connectorId, {
      syncId: input.syncId,
      now,
    });
  });
  return owned ? { removing } : "superseded";
}

/**
 * Takes the node out of the Core, as ADR-0049 of #252 does for Notion: the removal is asked in a transaction that holds
 * the sync as the connector's, and the Core is called after it closes, so a newer selection never waits for the Core.
 * Whatever the Core answers, a node that ought to be in the Core by then goes on the work list again; a node still
 * waiting for it is `removed` once the Core took it out. A removal that never answers (the network, the deadline) stays
 * the node's mark, and the batch is tried again. A node whose document is still on the queue is left for the next
 * pass, for the upsert would land after the removal. `paused` when the connector needs reconnecting (#255): checked
 * under the connector's lock, which a pause takes too, so a removal is never asked once the connector is paused.
 */
async function removeNode(
  deps: Pick<Deps, "db" | "core" | "clock">,
  input: SyncWorkflowInput,
  row: ConnectorRow,
  node: DriveNodeRow,
): Promise<Step<"removed" | "kept" | "superseded" | "paused">> {
  const now = deps.clock.now();
  const removalId = uuidv7(now);
  let version = 0;
  const asked = await deps.db.transaction(async (tx) => {
    const locked = await lockConnector(tx, input.workspaceId, input.connectorId);
    if (locked?.syncId !== input.syncId) return "superseded" as const;
    // #255 before #288: a paused Connection's removal waits and takes no version.
    if (locked.connectionState === "needs_reconnecting") return "paused" as const;
    if (await hasQueuedUpsert(tx, row.workspaceId, row.dataSourceId, node.nodeId)) return "kept" as const;
    // #288: taken under the connector's lock, as for Notion (notion-sweep.ts).
    version = await nextCoreVersion(tx);
    return (await askDriveRemoval(tx, row.workspaceId, node.id, { removalId, now })) ?? ("kept" as const);
  });
  if (!(asked instanceof Date)) return { ok: true, value: asked };
  const taken = await deps.core.removeDocument({
    workspace_id: toPublicId("workspace", row.workspaceId),
    data_source_id: toPublicId("dataSource", row.dataSourceId),
    document_id: node.nodeId,
    version,
  });
  // #288: a removal answered as superseded took nothing out, and settles as such.
  const settled =
    taken.ok || taken.error.answered
      ? await settleDriveRemoval(deps.db, row.workspaceId, row.id, {
          nodeRowId: node.id,
          removalId,
          askedAt: asked,
          taken: taken.ok && !taken.value.superseded,
          now: deps.clock.now(),
        })
      : "unchanged";
  if (taken.ok) return { ok: true, value: settled === "removed" ? "removed" : "kept" };
  return { ok: false, error: { code: taken.error.code, retryable: taken.error.code === "core_unavailable" } };
}

/**
 * One batch of the nodes waiting to leave the Core, after the row `after`: where the next one starts (null: none is
 * left in this pass) and how many the Core took out. `superseded` once a newer selection took the connector; `paused`
 * while it needs reconnecting, for the batch to be taken again from `after` once an Owner reconnects it (#255); the
 * Core down is for another attempt, and a refusal ends the sync in error.
 */
export async function removeDriveBatch(
  deps: Pick<Deps, "db" | "core" | "clock">,
  input: SyncWorkflowInput & { after: string | null },
): Promise<Step<"superseded" | "paused" | { next: string | null; removed: number }>> {
  const row = await ownedConnector(deps, input);
  if (!row) return { ok: true, value: "superseded" };
  const nodes = await removingDriveNodes(deps.db, row.workspaceId, row.id, input.after, REMOVALS_PER_BATCH);
  if (nodes.length === 0) return { ok: true, value: { next: null, removed: 0 } };
  let removed = 0;
  for (const node of nodes) {
    const outcome = await removeNode(deps, input, row, node);
    if (!outcome.ok) return outcome;
    if (outcome.value === "superseded" || outcome.value === "paused") return { ok: true, value: outcome.value };
    if (outcome.value === "removed") removed += 1;
  }
  return { ok: true, value: { next: nodes.at(-1)?.id ?? null, removed } };
}
