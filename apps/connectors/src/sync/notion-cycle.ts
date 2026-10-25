import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import { notionNode } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { childParents, pageNodeId, parentOf } from "../notion/parents.ts";
import { resolve } from "../notion/read.ts";
import { type NotionApi, NotionApiError, type NotionPage } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { FAILED_FOR_NOW } from "../upserts/upserts.ts";
import { pausedFor } from "./connection-state.ts";
import { notionFor, notionInterruption, type SyncFailure } from "./notion-sync.ts";
import {
  advanceChangesSince,
  countCycleUpserts,
  findConnector,
  lockSyncOwner,
  type NodeToSync,
  nodesByNodeId,
  requeueFailedWrites,
  requeueNodes,
} from "./sync.repo.ts";
import { ConnectorMoved, syncRead } from "./watched-api.ts";

// #252: the incremental cycle of a synced Notion connector. Without webhooks (epic #2), the cycle asks Notion for the
// pages edited since its cursor, the most recent first, and puts back on the sync's work list those inside the
// selection: a page under a node the sync reached, or a selected root. The sync's batches read them as they read the
// initial load, so a page found under one of them joins the list too. The cycle runs inside the sync's workflow, one
// after the other, and writes as the sync's owner: a sync a newer selection replaced finds nothing to do.

// Notion's search is eventually consistent and its times are to the minute: the cycle looks this far behind its cursor,
// and a page read before its last edit's minute closed is read again.
const LOOKBACK_MS = 10 * 60_000;
const NOTION_TIME_GRAIN_MS = 60_000;

type CycleOutcome = "superseded" | "paused" | { startedAtMs: number } | { waitMs: number };

/** The pages Notion says were edited from `since` on, the most recent first. */
async function editedSince(api: NotionApi, since: number): Promise<NotionPage[]> {
  const pages: NotionPage[] = [];
  let cursor: string | undefined;
  for (;;) {
    const list = await api.searchEditedPages(cursor);
    for (const page of list.results) {
      if (Date.parse(page.last_edited_time) < since) return pages;
      pages.push(page);
    }
    if (!list.has_more || list.next_cursor === null) return pages;
    cursor = list.next_cursor;
  }
}

/**
 * The cycle's look at Notion: the pages edited since the cursor that sit inside the selection go back on the sync's
 * work list, with their parents now, and the cursor moves to the time the look began. A page the sync read after its
 * edit, in the same place, stays as it is. `superseded` once a newer selection took the connector; `paused` while the
 * connector needs reconnecting (#255), with the cursor where it was, so the reconnected cycle looks from it again.
 */
export async function findNotionChanges(
  deps: Pick<Deps, "db" | "clock" | "logger" | "vault" | "notion" | "recordNotionCycleLag">,
  input: SyncWorkflowInput,
): Promise<{ ok: true; value: CycleOutcome } | { ok: false; error: SyncFailure }> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row || row.syncId !== input.syncId) return { ok: true, value: "superseded" };
  // #255: until an Owner reconnects, the cycle asks the vault and Notion for nothing, and writes nothing.
  if (row.connectionState === "needs_reconnecting") return { ok: true, value: "paused" };
  const startedAt = deps.clock.now();
  const since = row.changesSince ?? startedAt;
  const notion = await notionFor(deps, row, syncRead(input));
  if (!notion.ok) {
    if (notion.error.code !== "credential_invalid") return notion;
    return { ok: true, value: await pausedFor(deps, row, "credential_invalid") };
  }
  let changes: NodeToSync[];
  try {
    // A page in the trash is the sweep's to take out.
    const pages = (await editedSince(notion.value, since.getTime() - LOOKBACK_MS)).filter((page) => !page.in_trash);
    const places: Awaited<ReturnType<typeof resolve>>[] = [];
    for (const page of pages) places.push(await resolve(notion.value, parentOf(page.parent)));
    const known = new Map(
      (
        await nodesByNodeId(deps.db, input.workspaceId, input.connectorId, [
          ...pages.map((page) => pageNodeId(page.id)),
          ...places.flatMap((place) => (place.kind === "page" || place.kind === "database" ? [place.nodeId] : [])),
        ])
      ).map((node) => [node.nodeId, node]),
    );
    const selected = new Set(row.selection);
    changes = pages.flatMap((page, index) => {
      const nodeId = pageNodeId(page.id);
      const place = places[index];
      let parents: string[] | undefined;
      if (selected.has(nodeId)) parents = [nodeId];
      else if (place?.kind === "page" || place?.kind === "database") {
        // Under a node the sync reached and did not take out, whose root is still selected.
        const parent = known.get(place.nodeId);
        if (parent && parent.status !== "removed" && selected.has(parent.parents.at(-1) ?? "")) {
          parents = childParents(nodeId, parent.parents);
        }
      }
      if (parents === undefined) return [];
      const own = known.get(nodeId);
      const readAfterEdit =
        own?.readAt != null && own.readAt.getTime() >= Date.parse(page.last_edited_time) + NOTION_TIME_GRAIN_MS;
      const samePlace = own !== undefined && own.parents.join("/") === parents.join("/");
      if (own?.status === "done" && readAfterEdit && samePlace) return [];
      return [{ nodeId, kind: "page" as const, parents }];
    });
  } catch (error) {
    if (error instanceof ConnectorMoved) return { ok: true, value: "superseded" };
    if (!(error instanceof NotionApiError)) throw error;
    if (error.code === "unauthorized") return { ok: true, value: await pausedFor(deps, row, "provider_unauthorized") };
    return notionInterruption(error);
  }
  const now = deps.clock.now();
  const owned = await deps.db.transaction(async (tx) => {
    if (!(await lockSyncOwner(tx, input.workspaceId, input.connectorId, input.syncId))) return false;
    await requeueNodes(tx, input.workspaceId, input.connectorId, {
      syncId: input.syncId,
      now,
      ids: () => uuidv7(now),
      items: changes,
    });
    // #317: a page whose upsert failed with the Core down is read again, as one edited.
    await requeueFailedWrites(tx, notionNode, input, FAILED_FOR_NOW);
    await advanceChangesSince(tx, input.workspaceId, input.connectorId, startedAt);
    return true;
  });
  if (!owned) return { ok: true, value: "superseded" };
  deps.recordNotionCycleLag(startedAt.getTime() - since.getTime());
  return { ok: true, value: { startedAtMs: startedAt.getTime() } };
}

/**
 * The cycle ended: its work list is empty again. One log line, with how many documents it put on the queue, new or
 * edited, and the time it took: ids and numbers only (ADR-0014).
 */
export async function endNotionCycle(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  input: SyncWorkflowInput & { startedAtMs: number },
): Promise<void> {
  const row = await findConnector(deps.db, input.workspaceId, input.connectorId);
  if (!row) return;
  const counts = await countCycleUpserts(deps.db, input.workspaceId, row.dataSourceId, new Date(input.startedAtMs));
  deps.logger.info("notion cycle finished", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(input.syncId),
    created: counts.created,
    edited: counts.edited,
    durationMs: deps.clock.now().getTime() - input.startedAtMs,
  });
}
