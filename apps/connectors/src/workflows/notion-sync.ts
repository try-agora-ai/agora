import { ActivityFailure, ApplicationFailure, continueAsNew, proxyActivities, sleep } from "@temporalio/workflow";
import type { SyncActivities } from "../activities/sync.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";

/** How the sync ended, as the workflow returns it: never a title nor a text. */
type SyncWorkflowResult = { status: "synced" | "superseded" } | { status: "error"; errorCode: string };

// Steps (batches, waits and looks at the queue) before the workflow continues as a new run, so its history stays small
// on a workspace of many pages.
const STEPS_PER_RUN = 200;
// The wait between two looks at the queue, doubling from the first up to the last: an upsert retried by its own policy
// can take minutes (CONNECTORS_UPSERT_RETRY_MAX_MS).
const FIRST_QUEUE_WAIT_MS = 1_000;
const MAX_QUEUE_WAIT_MS = 60_000;

/**
 * One sync of a Notion connector (#251): the initial load of what the Owner selected and of everything under it. The
 * work list lives in the Connectors' database (`notion_node`); each activity takes a batch of it, reads it from Notion,
 * puts each page on the upsert queue and adds what it found under them. Once the list is empty, the workflow waits
 * for the queue to take every document of the sync to the Core, so `synced` and its counts are what the Core indexed.
 * The workflow carries ids only: no title, no text and no token enters Temporal's history (DEC-053). A wait Notion asks
 * for that the activity does not sleep itself is slept here, durably; Notion down is retried with a growing wait; a
 * token it refuses ends the sync in error.
 */
export async function notionSyncWorkflow(input: SyncWorkflowInput): Promise<SyncWorkflowResult> {
  const { syncNotionBatch } = proxyActivities<SyncActivities>({
    startToCloseTimeout: "15 minutes",
    retry: { initialInterval: "5 seconds", backoffCoefficient: 2, maximumInterval: "10 minutes", maximumAttempts: 12 },
  });
  // Only writes the end to the Connectors' own database: retried until it does.
  const { finishNotionSync } = proxyActivities<SyncActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  const { queuedSyncUpserts } = proxyActivities<SyncActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  try {
    let listDone = false;
    let queueWaitMs = FIRST_QUEUE_WAIT_MS;
    for (let step = 0; step < STEPS_PER_RUN; step++) {
      if (!listDone) {
        const taken = await syncNotionBatch(input);
        if (taken === "superseded") return { status: "superseded" };
        if (typeof taken === "object") await sleep(taken.waitMs);
        listDone = taken === "done";
        continue;
      }
      const queued = await queuedSyncUpserts(input);
      if (queued === "superseded") return { status: "superseded" };
      if (queued === 0) {
        await finishNotionSync(input, null);
        return { status: "synced" };
      }
      await sleep(queueWaitMs);
      queueWaitMs = Math.min(queueWaitMs * 2, MAX_QUEUE_WAIT_MS);
    }
  } catch (error) {
    if (!(error instanceof ActivityFailure)) throw error;
    const errorCode = error.cause instanceof ApplicationFailure && error.cause.type ? error.cause.type : "unknown";
    await finishNotionSync(input, errorCode);
    return { status: "error", errorCode };
  }
  return continueAsNew<typeof notionSyncWorkflow>(input);
}
