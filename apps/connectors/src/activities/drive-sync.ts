import { ApplicationFailure } from "@temporalio/activity";
import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { finishDriveSync, queuedDriveUpserts, syncDriveBatch } from "../sync/drive-sync.ts";

// Thin activities of Google Drive's sync (#253, skill `arquitetura`): each calls a use case and translates its outcome
// into what Temporal understands. The workflow only knows their type.

export function createDriveSyncActivities(deps: Deps) {
  return {
    /**
     * One batch of the sync's work list: `done` when nothing is left, `superseded` when a newer sync took over, `paused` while
     * the Connection needs reconnecting (#255), and the wait Google asked for when it still rate limits.
     */
    async syncDriveBatch(
      input: SyncWorkflowInput,
    ): Promise<"more" | "done" | "superseded" | "paused" | { waitMs: number }> {
      const taken = await syncDriveBatch(deps, input);
      if (taken.ok) return taken.value;
      deps.logger.warn("drive sync batch failed", { syncId: syncWorkflowId(input.syncId), code: taken.error.code });
      throw taken.error.retryable
        ? ApplicationFailure.retryable("The sync could not read Google Drive now", taken.error.code)
        : ApplicationFailure.nonRetryable("The sync cannot read Google Drive", taken.error.code);
    },

    /** How many of the sync's documents are still on their way to the Core. */
    async queuedDriveUpserts(input: SyncWorkflowInput): Promise<number | "superseded"> {
      return queuedDriveUpserts(deps, input);
    },

    /** The sync ends, synced or with the code of why it stopped. */
    async finishDriveSync(input: SyncWorkflowInput, errorCode: string | null): Promise<void> {
      await finishDriveSync(deps, { ...input, errorCode });
    },
  };
}

export type DriveSyncActivities = ReturnType<typeof createDriveSyncActivities>;
