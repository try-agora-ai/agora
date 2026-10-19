import { ActivityFailure, ApplicationFailure, continueAsNew, proxyActivities } from "@temporalio/workflow";
import type { SyncActivities } from "../activities/sync.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";

/** How the sync ended, as the workflow returns it: never a title nor a text. */
type SyncWorkflowResult = { status: "synced" | "superseded" } | { status: "error"; errorCode: string };

// Batches before the workflow continues as a new run, so its history stays small on a workspace of many pages.
const BATCHES_PER_RUN = 200;

/**
 * One sync of a Notion connector (#251): the initial load of what the Owner selected and of everything under it. The
 * work list lives in the Connectors' database (`notion_node`); each activity takes a batch of it, reads it from Notion,
 * puts each page on the upsert queue and adds what it found under them. The workflow carries ids only: no title, no
 * text and no token enters Temporal's history (DEC-053). Notion down, or still rate limiting after the waits it asked
 * for, is retried with a growing wait; a token it refuses ends the sync in error.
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
  try {
    for (let batch = 0; batch < BATCHES_PER_RUN; batch++) {
      const taken = await syncNotionBatch(input);
      if (taken === "superseded") return { status: "superseded" };
      if (taken === "done") {
        await finishNotionSync(input, null);
        return { status: "synced" };
      }
    }
  } catch (error) {
    if (!(error instanceof ActivityFailure)) throw error;
    const errorCode = error.cause instanceof ApplicationFailure && error.cause.type ? error.cause.type : "unknown";
    await finishNotionSync(input, errorCode);
    return { status: "error", errorCode };
  }
  return continueAsNew<typeof notionSyncWorkflow>(input);
}
