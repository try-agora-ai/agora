import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { childParents, notionIdOf, parentOf } from "../notion/parents.ts";
import { resolve } from "../notion/read.ts";
import { type NotionApi, NotionApiError } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { notionFor, notionInterruption, type SyncFailure } from "./notion-sync.ts";
import {
  type ConnectorRow,
  findConnector,
  hasQueuedUpsert,
  lockSyncOwner,
  markNodeRemoved,
  type NotionNodeRow,
  nodesByNodeId,
  requeueNodes,
  type SweepCursor,
  sweepCandidates,
} from "./sync.repo.ts";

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

/**
 * What a batch of the sweep says to the workflow: where the next one starts (null: the sweep is over), its counts, and
 * when it began, the first batch's being the sweep's start.
 */
type SweepOutcome =
  | "superseded"
  | { waitMs: number }
  | { next: string | null; checked: number; removed: number; startedAtMs: number };

/** The Core's removal failed: the transaction that marked the node is rolled back, and the batch tried again. */
class CoreRemovalFailed extends Error {
  override name = "CoreRemovalFailed";
  readonly code: string;

  constructor(code: string) {
    super(`The Core did not remove the document (${code})`);
    this.code = code;
  }
}

const cursorOf = (node: NotionNodeRow): string => `${node.parents.length}:${node.id}`;

function parseCursor(after: string | null): SweepCursor | null {
  if (after === null) return null;
  const [depth, id] = after.split(":");
  return { depth: Number(depth), id: id ?? "" };
}

/** Whether the node is still where the sync put it: its root selected, its ancestors in the Core, itself in Notion. */
async function fateOf(deps: Pick<Deps, "db">, api: NotionApi, row: ConnectorRow, node: NotionNodeRow): Promise<Fate> {
  const selected = new Set(row.selection);
  // A root the Owner no longer selects takes its tree out with it (ADR-0049 left this to #252).
  if (!selected.has(node.parents.at(-1) ?? "")) return { kind: "gone" };
  const ancestors = await nodesByNodeId(deps.db, row.workspaceId, row.id, node.parents.slice(1));
  // Checked after the pages above it: a page under one the sweep took out is gone with it, wherever Notion keeps it.
  if (ancestors.some((ancestor) => ancestor.status === "removed")) return { kind: "gone" };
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
  if (now === undefined || now.status === "removed" || !selected.has(now.parents.at(-1) ?? "")) return { kind: "gone" };
  const parents = childParents(node.nodeId, now.parents);
  return parents === undefined ? { kind: "gone" } : { kind: "moved", parents };
}

/**
 * One batch of the sweep, after the node `after`. A node gone is marked removed and taken out of the Core in one
 * transaction that holds the sync as the connector's, so a newer selection waits for the Core's answer and never puts
 * the page back before it is taken out; a node whose document is still on the queue is left for the next sweep. A node
 * moved inside the selection goes back on the work list with its new parents. `superseded` once a newer sync took the
 * connector; still rate limited, the wait Notion asked for.
 */
export async function sweepNotionBatch(
  deps: Pick<Deps, "db" | "vault" | "notion" | "core" | "clock">,
  input: SyncWorkflowInput & { after: string | null },
): Promise<{ ok: true; value: SweepOutcome } | { ok: false; error: SyncFailure }> {
  const startedAtMs = deps.clock.now().getTime();
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row || row.syncId !== input.syncId) return { ok: true, value: "superseded" };
  const nodes = await sweepCandidates(deps.db, row.workspaceId, row.id, parseCursor(input.after), BATCH_SIZE);
  if (nodes.length === 0) return { ok: true, value: { next: null, checked: 0, removed: 0, startedAtMs } };
  const notion = await notionFor(deps, row);
  if (!notion.ok) return notion;
  let removed = 0;
  for (const node of nodes) {
    let fate: Fate;
    try {
      fate = await fateOf(deps, notion.value, row, node);
    } catch (error) {
      if (!(error instanceof NotionApiError)) throw error;
      return notionInterruption(error);
    }
    if (fate.kind === "stays") continue;
    let outcome: "owned" | "superseded";
    try {
      outcome = await deps.db.transaction(async (tx) => {
        if (!(await lockSyncOwner(tx, row.workspaceId, row.id, input.syncId))) return "superseded";
        if (fate.kind === "moved") {
          const now = deps.clock.now();
          await requeueNodes(tx, row.workspaceId, row.id, {
            syncId: input.syncId,
            now,
            ids: () => uuidv7(now),
            items: [{ nodeId: node.nodeId, kind: node.kind, parents: fate.parents }],
          });
          return "owned";
        }
        if (await hasQueuedUpsert(tx, row.workspaceId, row.dataSourceId, node.nodeId)) return "owned";
        if (!(await markNodeRemoved(tx, row.workspaceId, node.id, deps.clock.now()))) return "owned";
        const taken = await deps.core.removeDocument({
          workspace_id: toPublicId("workspace", row.workspaceId),
          data_source_id: toPublicId("dataSource", row.dataSourceId),
          document_id: node.nodeId,
        });
        if (!taken.ok) throw new CoreRemovalFailed(taken.error.code);
        removed += 1;
        return "owned";
      });
    } catch (error) {
      if (!(error instanceof CoreRemovalFailed)) throw error;
      return { ok: false, error: { code: error.code, retryable: error.code === "core_unavailable" } };
    }
    if (outcome === "superseded") return { ok: true, value: "superseded" };
  }
  const last = nodes.at(-1);
  return {
    ok: true,
    value: { next: last === undefined ? null : cursorOf(last), checked: nodes.length, removed, startedAtMs },
  };
}

/**
 * The sweep ended: one log line with how many documents it checked and took out, and the time it took: ids and numbers
 * only (ADR-0014).
 */
export function endNotionSweep(
  deps: Pick<Deps, "clock" | "logger">,
  input: SyncWorkflowInput & { startedAtMs: number; checked: number; removed: number },
): void {
  deps.logger.info("notion sweep finished", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(input.syncId),
    checked: input.checked,
    removed: input.removed,
    durationMs: deps.clock.now().getTime() - input.startedAtMs,
  });
}
