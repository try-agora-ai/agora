import { ActivityFailure, condition, continueAsNew, proxyActivities, setHandler, sleep } from "@temporalio/workflow";
import type { DriveSyncActivities } from "../activities/drive-sync.ts";
import type { SyncDelayActivities } from "../activities/sync-delay.ts";
import type { SyncWorkflowStart } from "../ports/sync-launcher.ts";

import { reconnectedSignal } from "./signals.ts";
import { batchRetry, delays, failureCode, nextDelay, type SyncDelay } from "./sync-steps.ts";

/** How the sync ended, as the workflow returns it: never a name nor a text. */
type SyncWorkflowResult = { status: "synced" | "superseded" } | { status: "error"; errorCode: string };

/** A cycle under way: when it began and what it did so far. */
type Cycle = { startedAtMs: number; changes: number; queued: number; removed: number };

/**
 * Where the sync stands, carried from one run to the next: ids and numbers only. `cursors` takes the cursors in Drive's
 * changes, `load` reads the work list of the initial load, `queue` waits for its documents to reach the Core, `prune`
 * and `remove` take out of the Core what the load did not reach. Then, for as long as the sync is the connector's
 * (#254), `wait` sleeps until the next cycle, `changes` reads Drive's changes, `remove` takes out what left, and
 * `drain` reads what the changes put on the work list. `restart` starts the sync again after a lost cursor.
 */
type SyncState =
  | { stage: "cursors" }
  | { stage: "load" }
  | { stage: "queue"; waitMs: number }
  | { stage: "prune" }
  | { stage: "remove"; after: string | null; cycle: Cycle | null }
  | { stage: "wait" }
  | { stage: "changes"; cycle: Cycle; after: string | null }
  | { stage: "drain"; cycle: Cycle }
  | { stage: "restart" };

// As in Notion's sync (ADR-0049): steps (batches, waits and looks at the queue or at Drive) before the workflow
// continues as a new run, so its history stays small over the cycles of months, and the wait between two looks at the
// queue, doubling up to a minute.
const STEPS_PER_RUN = 200;
const FIRST_QUEUE_WAIT_MS = 1_000;
const MAX_QUEUE_WAIT_MS = 60_000;
// #255: how long a sync whose Connection needs reconnecting waits before it looks at the connector again, should the
// signal of the reconnection be lost on its way.
const RECONNECT_LOOK_MS = 60 * 60_000;

/**
 * One sync of a Google Drive connector: the initial load of the folders and shared drives the Owner selected and of
 * everything in them (#253), and then its incremental cycles, for as long as it is the connector's sync (#254). Before
 * the load reads Drive, the sync takes its cursors in Drive's changes. The work list lives in the Connectors' database
 * (`drive_node`); each activity takes a batch of it, reads it from Drive, puts each document on the upsert queue and
 * adds what it found in a folder. Once the list is empty, the workflow waits for the queue to take every document of
 * the load to the Core, takes out what the load did not reach, and only then says `synced`. Then, every cycle, it reads
 * Drive's changes since its cursors, takes out of the Core what was deleted, trashed or moved out of the selection, and
 * reads what was created, edited or moved inside it. The workflow carries ids only: no name, no text and no token enters
 * Temporal's history (DEC-053). A wait Google asks for that the activity does not sleep itself is slept here, durably;
 * Drive down is retried with a growing wait, and past the batch's attempts the sync is delayed and takes the step again
 * after a durable wait (#317); a token it refuses, or a credential the vault no longer gives, makes the sync wait for an
 * Owner to reconnect (#255); a cursor Drive no longer takes starts the sync again. Only a failure that comes back the
 * same ends the sync in error. A newer selection starts another sync, and this one ends at its next step.
 */
export async function driveSyncWorkflow(
  input: SyncWorkflowStart,
  from: SyncState = { stage: "cursors" },
  delayed: SyncDelay | null = null,
): Promise<SyncWorkflowResult> {
  const { startDriveCursors, syncDriveBatch, findDriveChanges, removeDriveBatch } =
    proxyActivities<DriveSyncActivities>({
      startToCloseTimeout: "15 minutes",
      retry: batchRetry(input),
    });
  // Read or write the Connectors' own database, or start a workflow: retried until they do.
  const {
    finishDriveSync,
    queuedDriveUpserts,
    pruneDriveSync,
    driveCycleMs,
    beginDriveCycle,
    endDriveCycle,
    newDriveSyncId,
    restartDriveSync,
  } = proxyActivities<DriveSyncActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  // #317: only write the Connectors' own database, retried until they do.
  const { delaySync, endSyncDelay } = proxyActivities<SyncDelayActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  let state = from;
  let delay = delayed;
  // Set before the first await, so a signal that arrived with the run is not lost.
  let reconnected = false;
  setHandler(reconnectedSignal, () => {
    reconnected = true;
  });
  // The step that paused is taken again after the wait: the batch, the take of the cursors, the cycle's page or the batch
  // of removals reads the connector again, and the work list, the cursors and the nodes marked to leave the Core are
  // where they were.
  const reconnection = async () => {
    await condition(() => reconnected, RECONNECT_LOOK_MS);
    reconnected = false;
  };
  for (let step = 0; step < STEPS_PER_RUN; step++) {
    try {
      switch (state.stage) {
        case "cursors": {
          const taken = await startDriveCursors(input);
          if (taken === "superseded") return { status: "superseded" };
          if (taken === "paused") {
            await reconnection();
            break;
          }
          if (typeof taken === "object") await sleep(taken.waitMs);
          else state = { stage: "load" };
          break;
        }
        case "load": {
          const taken = await syncDriveBatch(input);
          if (taken === "superseded") return { status: "superseded" };
          if (taken === "paused") {
            await reconnection();
            break;
          }
          if (typeof taken === "object") await sleep(taken.waitMs);
          if (taken === "done") state = { stage: "queue", waitMs: FIRST_QUEUE_WAIT_MS };
          break;
        }
        case "queue": {
          const queued = await queuedDriveUpserts(input);
          if (queued === "superseded") return { status: "superseded" };
          if (queued === 0) {
            state = { stage: "prune" };
            break;
          }
          await sleep(state.waitMs);
          state = { stage: "queue", waitMs: Math.min(state.waitMs * 2, MAX_QUEUE_WAIT_MS) };
          break;
        }
        case "prune": {
          if ((await pruneDriveSync(input)) === "superseded") return { status: "superseded" };
          state = { stage: "remove", after: null, cycle: null };
          break;
        }
        case "remove": {
          const removed = await removeDriveBatch(input, state.after);
          if (removed === "superseded") return { status: "superseded" };
          if (removed === "paused") {
            await reconnection();
            break;
          }
          const cycle =
            state.cycle === null ? null : { ...state.cycle, removed: state.cycle.removed + removed.removed };
          if (removed.next !== null) {
            state = { stage: "remove", after: removed.next, cycle };
            break;
          }
          if (cycle !== null) {
            state = { stage: "drain", cycle };
            break;
          }
          await finishDriveSync(input, null);
          state = { stage: "wait" };
          break;
        }
        case "wait": {
          // Asked at each wait, so a change of the configuration reaches the syncs already running.
          await sleep(await driveCycleMs());
          const begun = await beginDriveCycle(input);
          if (begun === "superseded") return { status: "superseded" };
          const cycle = { startedAtMs: begun.startedAtMs, changes: 0, queued: 0, removed: 0 };
          state = { stage: "changes", cycle, after: null };
          break;
        }
        case "changes": {
          const found = await findDriveChanges(input, state.after);
          if (found === "superseded") return { status: "superseded" };
          if (found === "paused") await reconnection();
          else if (found === "lost") state = { stage: "restart" };
          else if (found === "done") state = { stage: "remove", after: null, cycle: state.cycle };
          else if ("waitMs" in found) await sleep(found.waitMs);
          else {
            const { cycle } = state;
            state = {
              stage: "changes",
              cycle: { ...cycle, changes: cycle.changes + found.changes, queued: cycle.queued + found.queued },
              // A cursor read to its end is not read again in this cycle; one with pages left goes on.
              after: found.ended ? found.cursorId : state.after,
            };
          }
          break;
        }
        case "drain": {
          const taken = await syncDriveBatch(input);
          if (taken === "superseded") return { status: "superseded" };
          if (taken === "paused") {
            await reconnection();
            break;
          }
          if (typeof taken === "object") await sleep(taken.waitMs);
          if (taken === "done") {
            await endDriveCycle(input, state.cycle);
            state = { stage: "wait" };
          }
          break;
        }
        case "restart": {
          // The new id is taken by an activity, once, and kept in the history: a retry restarts the same sync.
          const newSyncId = await newDriveSyncId();
          await restartDriveSync(input, newSyncId);
          return { status: "superseded" };
        }
      }
      // #317: the step the sync was delayed at went through.
      if (delay !== null) {
        await endSyncDelay(input);
        delay = null;
      }
    } catch (error) {
      if (!(error instanceof ActivityFailure)) throw error;
      const errorCode = failureCode(error);
      if (delays(error)) {
        // The sync waits, durably, and takes the same step again: the stage is where it was. A reconnection ends the
        // wait: the Owner acted on the Connection, and the step is taken again now rather than up to an hour later.
        await delaySync(input, errorCode);
        delay = nextDelay(delay, input);
        await condition(() => reconnected, delay.waitMs);
        reconnected = false;
        continue;
      }
      await finishDriveSync(input, errorCode);
      return { status: "error", errorCode };
    }
  }
  return delay === null
    ? continueAsNew<typeof driveSyncWorkflow>(input, state)
    : continueAsNew<typeof driveSyncWorkflow>(input, state, delay);
}
