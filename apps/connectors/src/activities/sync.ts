import { ApplicationFailure } from "@temporalio/activity";
import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { finishNotionSync, queuedSyncUpserts, syncNotionBatch } from "../sync/notion-sync.ts";

// Thin activities of the sync (#251, skill `arquitetura`): each calls a use case and translates its outcome into
// what Temporal understands. The workflow only knows their type.

export function createSyncActivities(deps: Deps) {
  return {
    /**
     * One batch of the sync's work list: `done` when nothing is left, `superseded` when a newer sync took over, `paused` while
     * the Connection needs reconnecting (#255), and the wait Notion asked for when it still rate limits.
     */
    async syncNotionBatch(
      input: SyncWorkflowInput,
    ): Promise<"more" | "done" | "superseded" | "paused" | { waitMs: number }> {
      const taken = await syncNotionBatch(deps, input);
      if (taken.ok) return taken.value;
      deps.logger.warn("notion sync batch failed", { syncId: syncWorkflowId(input.syncId), code: taken.error.code });
      throw taken.error.retryable
        ? ApplicationFailure.retryable("The sync could not read Notion now", taken.error.code)
        : ApplicationFailure.nonRetryable("The sync cannot read Notion", taken.error.code);
    },

    /** How many of the sync's documents are still on their way to the Core. */
    async queuedSyncUpserts(input: SyncWorkflowInput): Promise<number | "superseded"> {
      return queuedSyncUpserts(deps, input);
    },

    /** The sync ends, synced or with the code of why it stopped. */
    async finishNotionSync(input: SyncWorkflowInput, errorCode: string | null): Promise<void> {
      await finishNotionSync(deps, { ...input, errorCode });
    },
  };
}

export type SyncActivities = ReturnType<typeof createSyncActivities>;
