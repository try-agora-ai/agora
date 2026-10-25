import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { childParents, notionIdOf, parentOf } from "../notion/parents.ts";
import { resolve } from "../notion/read.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import { pausedFor } from "./connection-state.ts";
import { requestRootsRead } from "./notion-roots.ts";
import { notionFor, notionInterruption, type SyncFailure } from "./notion-sync.ts";
import {
  type ConnectorRow,
  findConnector,
  hasQueuedUpsert,
  lockConnector,
  lockSyncOwner,
  markNodeRemoving,
  type NotionNodeRow,
  nodesByNodeId,
  requeueNodes,
  type SweepCursor,
  settleRemoval,
  sweepCandidates,
} from "./sync.repo.ts";
import { ConnectorMoved, connectionRead } from "./watched-api.ts";

// #252: the sweep of a synced Notion connector. Without webhooks (epic #2), nothing tells the Connectors that a page
// was deleted, put in the trash, unshared with the integration or moved out of the selection: the sweep asks Notion
// for each document the connector took to the Core and takes out, straight from the Core and off the queue, those
// that are gone. Notion's search is not used for this: it is eventually consistent, and a page it does not list yet
// is not a deleted one. A page moved to another place inside the selection goes back on the work list with its new
// parents instead.

// Nodes per activity: one call to Notion each, within its limit of requests, as a batch of the sync.
const BATCH_SIZE = 10;

/** What the sweep decided for a node: it stays, it is gone, or it moved inside the selection, with its new parents. */
type Fate = { kind: "stays" } | { kind: "gone" } | { kind: "moved"; parents: string[] };

/** What a batch of the sweep did so far: how many nodes it checked and took out, and when it began. */
type SweepProgress = { checked: number; removed: number; startedAtMs: number };

/**
 * What a batch of the sweep says to the workflow: where the next one starts (null: the sweep is over), or, still rate
 * limited, the wait Notion asked for and where to go on after it; with its counts and when it began, the first batch's
 * being the sweep's start. `paused` while the connector needs reconnecting (#255): the batch is read again from its
 * start once an Owner reconnects.
 */
export type SweepOutcome =
  | "superseded"
  | "paused"
  | (SweepProgress & { next: string | null })
  | (SweepProgress & { waitMs: number; after: string | null });

const cursorOf = (node: NotionNodeRow): string => `${node.parents.length}:${node.id}`;

function parseCursor(after: string | null): SweepCursor | null {
  if (after === null) return null;
  const [depth, id] = after.split(":");
  return { depth: Number(depth), id: id ?? "" };
}

const takenOut = (node: NotionNodeRow) => node.status === "removing" || node.status === "removed";

/** Whether the node is still where the sync put it: its root selected, its ancestors in the Core, itself in Notion. */
async function fateOf(deps: Pick<Deps, "db">, api: NotionApi, row: ConnectorRow, node: NotionNodeRow): Promise<Fate> {
  const selected = new Set(row.selection);
  // A root the Owner no longer selects takes its tree out with it (ADR-0049 left this to #252).
  if (!selected.has(node.parents.at(-1) ?? "")) return { kind: "gone" };
  const ancestors = await nodesByNodeId(deps.db, row.workspaceId, row.id, node.parents.slice(1));
  // Checked after the pages above it: a page under one the sweep took out is gone with it, wherever Notion keeps it.
  if (ancestors.some(takenOut)) return { kind: "gone" };
  let parent: Awaited<ReturnType<typeof resolve>>;
  try {
    const object =
      node.kind === "page" ? await api.page(notionIdOf(node.nodeId)) : await api.database(notionIdOf(node.nodeId));
    if (object.in_trash) return { kind: "gone" };
    if (node.parents.length === 1) return { kind: "stays" };
    parent = await resolve(api, parentOf(object.parent));
  } catch (error) {
    // Deleted, or no longer shared with the integration: Notion answers both as missing.
    if (error instanceof NotionApiError && error.code === "not_found") return { kind: "gone" };
    throw error;
  }
  if (parent.kind !== "page" && parent.kind !== "database") return { kind: "gone" };
  if (parent.nodeId === node.parents[1]) return { kind: "stays" };
  const [now] = await nodesByNodeId(deps.db, row.workspaceId, row.id, [parent.nodeId]);
  if (now === undefined || takenOut(now) || !selected.has(now.parents.at(-1) ?? "")) return { kind: "gone" };
  const parents = childParents(node.nodeId, now.parents);
  return parents === undefined ? { kind: "gone" } : { kind: "moved", parents };
}

/**
 * Puts the node back on the work list with `parents`, in a transaction that holds the sync as the connector's. A node
 * whose removal never answered keeps waiting for it, to be read again by each sweep while the removal may still reach
 * the Core (ADR-0049). False when a newer sync took the connector.
 */
async function requeue(
  deps: Pick<Deps, "db" | "clock">,
  input: SyncWorkflowInput,
  node: NotionNodeRow,
  parents: string[],
): Promise<boolean> {
  return deps.db.transaction(async (tx) => {
    if (!(await lockSyncOwner(tx, input.workspaceId, input.connectorId, input.syncId))) return false;
    const now = deps.clock.now();
    await requeueNodes(tx, input.workspaceId, input.connectorId, {
      syncId: input.syncId,
      now,
      ids: () => uuidv7(now),
      items: [{ nodeId: node.nodeId, kind: node.kind, parents }],
    });
    return true;
  });
}

/**
 * Takes the node out of the Core. ADR-0049: the node is marked `removing` in a transaction that holds the sync as the
 * connector's, and the Core is called after it, so a newer selection never waits for the Core. Whatever the Core
 * answers, taken out or refused, a node that ought to be in the Core by then, put back by a selection or a cycle, goes
 * on the work list again, for its read may have reached the Core before the removal; a node still waiting for it is
 * `removed` once the Core took it out. A removal that never answers (the network, the deadline) stays the node's mark:
 * the batch is tried again, and each sweep reads again a node still in place while the mark is there. A node whose
 * document is still on the queue is left for the next sweep, for the upsert would land after the removal. `paused` when
 * the connector needs reconnecting (#255): checked under the connector's lock, which a pause takes too, so a removal is
 * never asked once the connector is paused, even by a batch that read the connector before the pause.
 */
async function removeNode(
  deps: Pick<Deps, "db" | "core" | "clock">,
  input: SyncWorkflowInput,
  row: ConnectorRow,
  node: NotionNodeRow,
): Promise<{ ok: true; value: "removed" | "kept" | "superseded" | "paused" } | { ok: false; error: SyncFailure }> {
  const now = deps.clock.now();
  const removalId = uuidv7(now);
  let version = 0;
  const marked = await deps.db.transaction(async (tx) => {
    const locked = await lockConnector(tx, row.workspaceId, row.id);
    if (locked?.syncId !== input.syncId) return "superseded";
    if (locked.connectionState === "needs_reconnecting") return "paused";
    if (await hasQueuedUpsert(tx, row.workspaceId, row.dataSourceId, node.nodeId)) return "kept";
    // #288: taken under the connector's lock, after the read of any selection or cycle that put the node back before.
    version = await nextCoreVersion(tx);
    return (await markNodeRemoving(tx, row.workspaceId, node.id, { removalId, now })) ?? "kept";
  });
  if (!(marked instanceof Date)) return { ok: true, value: marked };
  const taken = await deps.core.removeDocument({
    workspace_id: toPublicId("workspace", row.workspaceId),
    data_source_id: toPublicId("dataSource", row.dataSourceId),
    document_id: node.nodeId,
    version,
  });
  // #288: a removal the Core answered as superseded took nothing out, for a newer read reached it: it settles as one
  // that did not take the node out, which stays `removing` for the next sweep if it still waits to leave.
  const settled =
    taken.ok || taken.error.answered
      ? await settleRemoval(deps.db, row.workspaceId, row.id, {
          nodeRowId: node.id,
          removalId,
          askedAt: marked,
          taken: taken.ok && !taken.value.superseded,
          now: deps.clock.now(),
        })
      : "unchanged";
  if (taken.ok) return { ok: true, value: settled === "removed" ? "removed" : "kept" };
  return { ok: false, error: { code: taken.error.code, retryable: taken.error.code === "core_unavailable" } };
}

/**
 * One batch of the sweep, after the node `after`. A node gone is taken out of the Core; a node moved inside the
 * selection goes back on the work list with its new parents, and so does one still in place whose last removal never
 * told how it ended. `superseded` once a newer sync took the connector; still rate limited, the wait Notion asked for,
 * with what the batch did before it. While the connector needs reconnecting, the batch asks Notion for nothing and takes
 * nothing out: the credential that stopped working says nothing of what is gone (#255).
 */
export async function sweepNotionBatch(
  deps: Pick<Deps, "db" | "vault" | "notion" | "core" | "clock" | "logger">,
  input: SyncWorkflowInput & { after: string | null },
): Promise<{ ok: true; value: SweepOutcome } | { ok: false; error: SyncFailure }> {
  const startedAtMs = deps.clock.now().getTime();
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row || row.syncId !== input.syncId) return { ok: true, value: "superseded" };
  if (row.connectionState === "needs_reconnecting") return { ok: true, value: "paused" };
  const nodes = await sweepCandidates(deps.db, row.workspaceId, row.id, parseCursor(input.after), BATCH_SIZE);
  if (nodes.length === 0) return { ok: true, value: { next: null, checked: 0, removed: 0, startedAtMs } };
  // #316: a removed Connection stops the sweep's calls; a newer selection does not, as before: the batch ends its
  // checks, and its writes, which hold the sync as the connector's, say `superseded`.
  const notion = await notionFor(deps, row, connectionRead(row));
  if (!notion.ok) {
    if (notion.error.code !== "credential_invalid") return notion;
    return { ok: true, value: await pausedFor(deps, row, "credential_invalid") };
  }
  let after = input.after;
  let checked = 0;
  let removed = 0;
  for (const node of nodes) {
    let fate: Fate;
    try {
      fate = await fateOf(deps, notion.value, row, node);
    } catch (error) {
      if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
      if (!(error instanceof NotionApiError)) throw error;
      if (error.code === "unauthorized")
        return { ok: true, value: await pausedFor(deps, row, "provider_unauthorized") };
      const interruption = notionInterruption(error);
      if (!interruption.ok) return interruption;
      // What the batch took out so far still counts: after the wait, the sweep goes on from the node it stopped at.
      return { ok: true, value: { waitMs: interruption.value.waitMs, after, checked, removed, startedAtMs } };
    }
    if (fate.kind === "gone") {
      const outcome = await removeNode(deps, input, row, node);
      if (!outcome.ok) return outcome;
      if (outcome.value === "superseded" || outcome.value === "paused") return { ok: true, value: outcome.value };
      if (outcome.value === "removed") removed += 1;
    } else if (fate.kind === "moved" || node.removalId !== null) {
      const parents = fate.kind === "moved" ? fate.parents : node.parents;
      if (!(await requeue(deps, input, node, parents))) return { ok: true, value: "superseded" };
    }
    after = cursorOf(node);
    checked += 1;
  }
  return { ok: true, value: { next: after, checked, removed, startedAtMs } };
}

/**
 * The sweep ended: the roots are read again, and one log line says how many documents it checked and took out, and the
 * time it took: ids and numbers only (ADR-0014).
 */
export async function endNotionSweep(
  deps: Pick<Deps, "db" | "clock" | "logger" | "rootsReader">,
  input: SyncWorkflowInput & { startedAtMs: number; checked: number; removed: number },
): Promise<void> {
  // #318: the roots are read again at the sweep's pace, so what was shared with the integration since shows in the
  // dialog without a refresh.
  await requestRootsRead(deps, input);
  deps.logger.info("notion sweep finished", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(input.syncId),
    checked: input.checked,
    removed: input.removed,
    durationMs: deps.clock.now().getTime() - input.startedAtMs,
  });
}
