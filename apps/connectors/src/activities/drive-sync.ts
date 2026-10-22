import { ApplicationFailure } from "@temporalio/activity";
import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { newDriveSyncId, restartDriveSync, startDriveCursors } from "../sync/drive-cursors.ts";
import { beginDriveCycle, endDriveCycle, findDriveChanges } from "../sync/drive-cycle.ts";
import { pruneDriveSync, removeDriveBatch } from "../sync/drive-removals.ts";
import { finishDriveSync, queuedDriveUpserts, type SyncFailure, syncDriveBatch } from "../sync/drive-sync.ts";

// Thin activities of Google Drive's sync (#253, #254, skill `arquitetura`): each calls a use case and translates its
// outcome into what Temporal understands. The workflow only knows their type.

export function createDriveSyncActivities(deps: Deps) {
  /** A failure of the sync, as Temporal retries it or not: logged with its code, never Google's or the Core's message. */
  const failure = (message: string, input: SyncWorkflowInput, error: SyncFailure) => {
    deps.logger.warn(message, { syncId: syncWorkflowId(input.syncId), code: error.code });
    return error.retryable
      ? ApplicationFailure.retryable("The sync could not go on now", error.code)
      : ApplicationFailure.nonRetryable("The sync cannot go on", error.code);
  };

  return {
    /**
     * #254: the sync's cursors in Drive's changes, taken before its initial load reads anything; `superseded` when a
     * newer sync took over, `paused` while the Connection needs reconnecting (#255), and the wait Google asked for when
     * it still rate limits.
     */
    async startDriveCursors(input: SyncWorkflowInput): Promise<"done" | "superseded" | "paused" | { waitMs: number }> {
      const started = await startDriveCursors(deps, input);
      if (!started.ok) throw failure("drive cursors failed", input, started.error);
      return started.value;
    },

    /**
     * One batch of the sync's work list: `done` when nothing is left, `superseded` when a newer sync took over, `paused` while
     * the Connection needs reconnecting (#255), and the wait Google asked for when it still rate limits.
     */
    async syncDriveBatch(
      input: SyncWorkflowInput,
    ): Promise<"more" | "done" | "superseded" | "paused" | { waitMs: number }> {
      const taken = await syncDriveBatch(deps, input);
      if (taken.ok) return taken.value;
      throw failure("drive sync batch failed", input, taken.error);
    },

    /** How many of the sync's documents are still on their way to the Core. */
    async queuedDriveUpserts(input: SyncWorkflowInput): Promise<number | "superseded"> {
      return queuedDriveUpserts(deps, input);
    },

    /** #254: the initial load ended; what it did not reach starts to leave the Core. */
    async pruneDriveSync(input: SyncWorkflowInput): Promise<"superseded" | { removing: number }> {
      return pruneDriveSync(deps, input);
    },

    /** #254: one batch of the nodes waiting to leave the Core, after the row `after`. */
    async removeDriveBatch(
      input: SyncWorkflowInput,
      after: string | null,
    ): Promise<"superseded" | "paused" | { next: string | null; removed: number }> {
      const removed = await removeDriveBatch(deps, { ...input, after });
      if (!removed.ok) throw failure("drive removal failed", input, removed.error);
      return removed.value;
    },

    /** #254: how often a synced connector asks Drive what changed, from the configuration. */
    async driveCycleMs(): Promise<number> {
      return deps.driveCycleMs;
    },

    /** #254: a cycle begins. */
    async beginDriveCycle(input: SyncWorkflowInput): Promise<"superseded" | { startedAtMs: number }> {
      return beginDriveCycle(deps, input);
    },

    /**
     * #254: one page of the cycle's changes, of the first cursor after `after`; `paused` while the Connection needs
     * reconnecting (#255).
     */
    async findDriveChanges(
      input: SyncWorkflowInput,
      after: string | null,
    ): Promise<
      | "done"
      | "lost"
      | "paused"
      | "superseded"
      | { waitMs: number }
      | { cursorId: string; ended: boolean; changes: number; queued: number; removing: number }
    > {
      const found = await findDriveChanges(deps, { ...input, after });
      if (!found.ok) throw failure("drive cycle failed", input, found.error);
      return found.value;
    },

    /** #254: the id of the sync that starts again after a lost cursor. */
    async newDriveSyncId(): Promise<string> {
      return newDriveSyncId(deps);
    },

    /** #254: Drive lost a cursor of the sync, which starts again as `newSyncId`. */
    async restartDriveSync(input: SyncWorkflowInput, newSyncId: string): Promise<"restarted" | "superseded"> {
      return restartDriveSync(deps, { ...input, newSyncId });
    },

    /** #254: the cycle's work list is empty again: one log line with its counts. */
    async endDriveCycle(
      input: SyncWorkflowInput,
      cycle: { startedAtMs: number; changes: number; queued: number; removed: number },
    ): Promise<void> {
      endDriveCycle(deps, { ...input, ...cycle });
    },

    /** The sync ends, synced or with the code of why it stopped. */
    async finishDriveSync(input: SyncWorkflowInput, errorCode: string | null): Promise<void> {
      await finishDriveSync(deps, { ...input, errorCode });
    },
  };
}

export type DriveSyncActivities = ReturnType<typeof createDriveSyncActivities>;
