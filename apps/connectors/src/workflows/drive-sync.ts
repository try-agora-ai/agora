import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  continueAsNew,
  proxyActivities,
  setHandler,
  sleep,
} from "@temporalio/workflow";
import type { DriveSyncActivities } from "../activities/drive-sync.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { reconnectedSignal } from "./signals.ts";

/** How the sync ended, as the workflow returns it: never a name nor a text. */
type SyncWorkflowResult = { status: "synced" | "superseded" } | { status: "error"; errorCode: string };

// As in Notion's sync (ADR-0049): steps (batches, waits and looks at the queue) before the workflow continues as a
// new run, and the wait between two looks at the queue, doubling up to a minute.
const STEPS_PER_RUN = 200;
const FIRST_QUEUE_WAIT_MS = 1_000;
const MAX_QUEUE_WAIT_MS = 60_000;
// #255: how long a sync whose Connection needs reconnecting waits before it looks at the connector again, should the
// signal of the reconnection be lost on its way.
const RECONNECT_LOOK_MS = 60 * 60_000;

/**
 * One sync of a Google Drive connector (#253): the initial load of the folders and shared drives the Owner selected
 * and of everything in them. The work list lives in the Connectors' database (`drive_node`); each activity takes a
 * batch of it, reads it from Drive, puts each document on the upsert queue and adds what it found in a folder. Once
 * the list is empty, the workflow waits for the queue to take every document of the sync to the Core, so `synced` and
 * its counts are what the Core indexed. The workflow carries ids only: no name, no text and no token enters Temporal's
 * history (DEC-053). A wait Google asks for that the activity does not sleep itself is slept here, durably; Drive down
 * is retried with a growing wait; a token it refuses, or a credential the vault no longer gives, makes the sync wait for
 * an Owner to reconnect (#255).
 */
export async function driveSyncWorkflow(input: SyncWorkflowInput): Promise<SyncWorkflowResult> {
  const { syncDriveBatch } = proxyActivities<DriveSyncActivities>({
    startToCloseTimeout: "15 minutes",
    retry: { initialInterval: "5 seconds", backoffCoefficient: 2, maximumInterval: "10 minutes", maximumAttempts: 12 },
  });
  // Only read and write the Connectors' own database: retried until they do.
  const { finishDriveSync, queuedDriveUpserts } = proxyActivities<DriveSyncActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  // Set before the first await, so a signal that arrived with the run is not lost.
  let reconnected = false;
  setHandler(reconnectedSignal, () => {
    reconnected = true;
  });
  try {
    let listDone = false;
    let queueWaitMs = FIRST_QUEUE_WAIT_MS;
    for (let step = 0; step < STEPS_PER_RUN; step++) {
      if (!listDone) {
        const taken = await syncDriveBatch(input);
        if (taken === "superseded") return { status: "superseded" };
        if (taken === "paused") {
          // The work list waits, as it is, for an Owner to reconnect; the next batch reads on from it.
          await condition(() => reconnected, RECONNECT_LOOK_MS);
          reconnected = false;
          continue;
        }
        if (typeof taken === "object") await sleep(taken.waitMs);
        listDone = taken === "done";
        continue;
      }
      const queued = await queuedDriveUpserts(input);
      if (queued === "superseded") return { status: "superseded" };
      if (queued === 0) {
        await finishDriveSync(input, null);
        return { status: "synced" };
      }
      await sleep(queueWaitMs);
      queueWaitMs = Math.min(queueWaitMs * 2, MAX_QUEUE_WAIT_MS);
    }
  } catch (error) {
    if (!(error instanceof ActivityFailure)) throw error;
    const errorCode = error.cause instanceof ApplicationFailure && error.cause.type ? error.cause.type : "unknown";
    await finishDriveSync(input, errorCode);
    return { status: "error", errorCode };
  }
  return continueAsNew<typeof driveSyncWorkflow>(input);
}
