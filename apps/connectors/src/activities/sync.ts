import { ApplicationFailure } from "@temporalio/activity";
import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { syncWorkflowId } from "../queues.ts";
import { endNotionCycle, findNotionChanges } from "../sync/notion-cycle.ts";
import { endNotionSweep, type SweepOutcome, sweepNotionBatch } from "../sync/notion-sweep.ts";
import { finishNotionSync, queuedSyncUpserts, type SyncFailure, syncNotionBatch } from "../sync/notion-sync.ts";

// Thin activities of the sync (#251, skill `arquitetura`): each calls a use case and translates its outcome into
// what Temporal understands. The workflow only knows their type.

export function createSyncActivities(deps: Deps) {
  /** A failure of the sync, as Temporal retries it or not: logged with its code, never Notion's or the Core's message. */
  const failure = (message: string, input: SyncWorkflowInput, error: SyncFailure) => {
    deps.logger.warn(message, { syncId: syncWorkflowId(input.syncId), code: error.code });
    return error.retryable
      ? ApplicationFailure.retryable("The sync could not go on now", error.code)
      : ApplicationFailure.nonRetryable("The sync cannot go on", error.code);
  };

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
      throw failure("notion sync batch failed", input, taken.error);
    },

    /** How many of the sync's documents are still on their way to the Core. */
    async queuedSyncUpserts(input: SyncWorkflowInput): Promise<number | "superseded"> {
      return queuedSyncUpserts(deps, input);
    },

    /** #252: how often the cycles and the sweeps run, from the configuration. */
    async notionCadence(): Promise<{ cycleMs: number; sweepMs: number }> {
      return deps.notionCadence;
    },

    /**
     * #252: the cycle's look at Notion. What changed inside the selection is back on the work list; `superseded` when a
     * newer sync took over, `paused` while the Connection needs reconnecting (#255), and the wait Notion asked for when
     * it still rate limits.
     */
    async findNotionChanges(
      input: SyncWorkflowInput,
    ): Promise<"superseded" | "paused" | { startedAtMs: number } | { waitMs: number }> {
      const found = await findNotionChanges(deps, input);
      if (!found.ok) throw failure("notion cycle failed", input, found.error);
      return found.value;
    },

    /** #252: the cycle's work list is empty again: one log line with its counts. */
    async endNotionCycle(input: SyncWorkflowInput, startedAtMs: number): Promise<void> {
      await endNotionCycle(deps, { ...input, startedAtMs });
    },

    /**
     * #252: one batch of the sweep, after the node `after`: where the next starts (null: the sweep is over) and its
     * counts; `superseded` when a newer sync took over, `paused` while the Connection needs reconnecting (#255), and the
     * wait Notion asked for when it still rate limits, with the counts so far and where to go on.
     */
    async sweepNotionBatch(input: SyncWorkflowInput, after: string | null): Promise<SweepOutcome> {
      const swept = await sweepNotionBatch(deps, { ...input, after });
      if (!swept.ok) throw failure("notion sweep batch failed", input, swept.error);
      return swept.value;
    },

    /** #252: the sweep ended: one log line with its counts; and the roots are read again (#318). */
    async endNotionSweep(
      input: SyncWorkflowInput,
      sweep: { startedAtMs: number; checked: number; removed: number },
    ): Promise<void> {
      await endNotionSweep(deps, { ...input, ...sweep });
    },

    /** The sync ends, synced or with the code of why it stopped. */
    async finishNotionSync(input: SyncWorkflowInput, errorCode: string | null): Promise<void> {
      await finishNotionSync(deps, { ...input, errorCode });
    },
  };
}

export type SyncActivities = ReturnType<typeof createSyncActivities>;
