import type { Deps } from "../deps.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { delaySync, endSyncDelay } from "../sync/sync-delay.ts";

// #317: thin activities of a delay of a sync, of either provider (skill `arquitetura`). They only write the Connectors'
// own database.

export function createSyncDelayActivities(deps: Deps) {
  return {
    /** The sync's batch failed past its attempts for `code`, a failure that may resolve itself: the sync is delayed. */
    async delaySync(input: SyncWorkflowInput, code: string): Promise<void> {
      await delaySync(deps, { ...input, code });
    },

    /** A step of the delayed sync went through. */
    async endSyncDelay(input: SyncWorkflowInput): Promise<void> {
      await endSyncDelay(deps, input);
    },
  };
}

export type SyncDelayActivities = ReturnType<typeof createSyncDelayActivities>;
