import { toPublicId } from "@agora/contracts";
import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { clearSyncDelay, markSyncDelayed } from "./sync.repo.ts";

// #317: as Dust lets Temporal retry a connector's failure that may resolve itself (connectors/src/lib/
// temporal_monitoring.ts, commit d875b06de1f2a7363c913e5f72f34aac367aaa34) and shows the sync as delayed
// (front/components/data_source/DataSourceSyncChip.tsx), a sync whose batch failed past its attempts for such a failure
// (the source or the Core down) is delayed, not in error: its workflow waits and takes the step again, and the delay
// ends with the first step that goes through. One log line as the sync becomes delayed and one as it no longer is,
// with ids and the code only (ADR-0014).

/** The sync is delayed by `code`, the reason of its batch's last attempt; counted once per delay, by provider and code. */
export async function delaySync(
  deps: Pick<Deps, "db" | "clock" | "logger" | "recordSyncDelayed">,
  input: SyncWorkflowInput & { code: string },
): Promise<void> {
  const now = deps.clock.now();
  const marked = await markSyncDelayed(deps.db, input.workspaceId, input.connectorId, {
    syncId: input.syncId,
    code: input.code,
    now,
  });
  // A delay already under way keeps when it began; only the first one is news.
  if (!marked || marked.since.getTime() !== now.getTime()) return;
  deps.logger.warn("sync delayed", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(input.syncId),
    provider: marked.provider,
    code: input.code,
  });
  deps.recordSyncDelayed(marked.provider, input.code);
}

/** A step of the delayed sync went through: it is no longer delayed. */
export async function endSyncDelay(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  input: SyncWorkflowInput,
): Promise<void> {
  const cleared = await clearSyncDelay(deps.db, input.workspaceId, input.connectorId, input.syncId);
  if (!cleared) return;
  deps.logger.info("sync no longer delayed", {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectorId),
    syncId: syncWorkflowId(input.syncId),
    provider: cleared.provider,
    code: cleared.code,
    delayedMs: Math.max(0, deps.clock.now().getTime() - cleared.since.getTime()),
  });
}
