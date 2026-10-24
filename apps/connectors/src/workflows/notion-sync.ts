import { ActivityFailure, condition, continueAsNew, proxyActivities, setHandler, sleep } from "@temporalio/workflow";
import type { SyncActivities } from "../activities/sync.ts";
import type { SyncDelayActivities } from "../activities/sync-delay.ts";
import type { SyncWorkflowStart } from "../ports/sync-launcher.ts";
import { reconnectedSignal } from "./signals.ts";
import { batchRetry, delays, failureCode, nextDelay, type SyncDelay } from "./sync-steps.ts";

/** How the sync ended, as the workflow returns it: never a title nor a text. */
type SyncWorkflowResult = { status: "synced" | "superseded" } | { status: "error"; errorCode: string };

/**
 * Where the sync stands, carried from one run to the next: ids and numbers only. `load` reads the work list of the
 * initial load and `queue` waits for its documents to reach the Core; then, for as long as the sync is the connector's,
 * `wait` sleeps until the next cycle, `changes` asks Notion what changed, `sweep`, once its interval went by, takes out
 * of the Core what is gone, and `drain` reads what the cycle and the sweep put on the work list (#252).
 */
type SyncState =
  | { stage: "load" }
  | { stage: "queue"; waitMs: number }
  | { stage: "wait"; sinceSweepMs: number }
  | { stage: "changes"; sinceSweepMs: number; sweepDue: boolean }
  | { stage: "sweep"; cycleStartedAtMs: number; after: string | null; sweep: SweepCounts | null }
  | { stage: "drain"; cycleStartedAtMs: number; sinceSweepMs: number };

/** A sweep under way: when it began and what it did so far. */
type SweepCounts = { startedAtMs: number; checked: number; removed: number };

// Steps (batches, waits and looks at the queue or at Notion) before the workflow continues as a new run, so its history
// stays small on a workspace of many pages and over the cycles of months.
const STEPS_PER_RUN = 200;
// The wait between two looks at the queue, doubling from the first up to the last: an upsert retried by its own policy
// can take minutes (CONNECTORS_UPSERT_RETRY_MAX_MS).
const FIRST_QUEUE_WAIT_MS = 1_000;
const MAX_QUEUE_WAIT_MS = 60_000;
// #255: how long a sync whose Connection needs reconnecting waits before it looks at the connector again, should the
// signal of the reconnection be lost on its way.
const RECONNECT_LOOK_MS = 60 * 60_000;

/**
 * One sync of a Notion connector: the initial load of what the Owner selected and of everything under it (#251), and
 * then its incremental cycles, for as long as it is the connector's sync (#252). The work list lives in the Connectors'
 * database (`notion_node`); each activity takes a batch of it, reads it from Notion, puts each page on the upsert queue
 * and adds what it found under them. Once the list is empty, the workflow waits for the queue to take every document of
 * the load to the Core, so `synced` and its counts are what the Core indexed. Then, every cycle, it puts back on the
 * list the pages Notion says were edited inside the selection, and reads them the same way. The workflow carries ids
 * only: no title, no text and no token enters Temporal's history (DEC-053). A wait Notion asks for that the activity
 * does not sleep itself is slept here, durably; Notion down is retried with a growing wait, and past the batch's
 * attempts the sync is delayed and takes the step again after a durable wait (#317); a token it refuses, or a
 * credential the vault no longer gives, makes the load, a cycle or a sweep wait, where it is, for an Owner to reconnect
 * (#255). Only a failure that comes back the same ends the sync in error. A newer selection starts another sync, and
 * this one ends at its next step.
 */
export async function notionSyncWorkflow(
  input: SyncWorkflowStart,
  from: SyncState = { stage: "load" },
  delayed: SyncDelay | null = null,
): Promise<SyncWorkflowResult> {
  const { syncNotionBatch, findNotionChanges, sweepNotionBatch } = proxyActivities<SyncActivities>({
    startToCloseTimeout: "15 minutes",
    retry: batchRetry(input),
  });
  // Only read or write the Connectors' own database: retried until they do.
  const { finishNotionSync, queuedSyncUpserts, notionCadence, endNotionCycle, endNotionSweep } =
    proxyActivities<SyncActivities>({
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
  // The step that paused is taken again after the wait: the batch, the cycle's look or the sweep's batch reads the
  // connector again, and the work list and the cycle's cursor are where they were.
  const reconnection = async () => {
    await condition(() => reconnected, RECONNECT_LOOK_MS);
    reconnected = false;
  };
  for (let step = 0; step < STEPS_PER_RUN; step++) {
    try {
      switch (state.stage) {
        case "load": {
          const taken = await syncNotionBatch(input);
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
          const queued = await queuedSyncUpserts(input);
          if (queued === "superseded") return { status: "superseded" };
          if (queued === 0) {
            await finishNotionSync(input, null);
            state = { stage: "wait", sinceSweepMs: 0 };
            break;
          }
          await sleep(state.waitMs);
          state = { stage: "queue", waitMs: Math.min(state.waitMs * 2, MAX_QUEUE_WAIT_MS) };
          break;
        }
        case "wait": {
          // Asked at each wait, so a change of the configuration reaches the syncs already running.
          const cadence = await notionCadence();
          await sleep(cadence.cycleMs);
          const sinceSweepMs = state.sinceSweepMs + cadence.cycleMs;
          const sweepDue = sinceSweepMs >= cadence.sweepMs;
          state = { stage: "changes", sinceSweepMs: sweepDue ? 0 : sinceSweepMs, sweepDue };
          break;
        }
        case "changes": {
          const changes = await findNotionChanges(input);
          if (changes === "superseded") return { status: "superseded" };
          if (changes === "paused") await reconnection();
          else if ("waitMs" in changes) await sleep(changes.waitMs);
          else if (state.sweepDue)
            state = { stage: "sweep", cycleStartedAtMs: changes.startedAtMs, after: null, sweep: null };
          else state = { stage: "drain", cycleStartedAtMs: changes.startedAtMs, sinceSweepMs: state.sinceSweepMs };
          break;
        }
        case "sweep": {
          const swept = await sweepNotionBatch(input, state.after);
          if (swept === "superseded") return { status: "superseded" };
          if (swept === "paused") {
            await reconnection();
            break;
          }
          const sweep = {
            startedAtMs: state.sweep?.startedAtMs ?? swept.startedAtMs,
            checked: (state.sweep?.checked ?? 0) + swept.checked,
            removed: (state.sweep?.removed ?? 0) + swept.removed,
          };
          if ("waitMs" in swept) {
            // What the batch did before Notion asked for the wait counts; the sweep goes on from where it stopped.
            state = { ...state, after: swept.after, sweep };
            await sleep(swept.waitMs);
            break;
          }
          if (swept.next !== null) {
            state = { ...state, after: swept.next, sweep };
            break;
          }
          await endNotionSweep(input, sweep);
          state = { stage: "drain", cycleStartedAtMs: state.cycleStartedAtMs, sinceSweepMs: 0 };
          break;
        }
        case "drain": {
          const taken = await syncNotionBatch(input);
          if (taken === "superseded") return { status: "superseded" };
          if (taken === "paused") {
            await reconnection();
            break;
          }
          if (typeof taken === "object") await sleep(taken.waitMs);
          if (taken === "done") {
            await endNotionCycle(input, state.cycleStartedAtMs);
            state = { stage: "wait", sinceSweepMs: state.sinceSweepMs };
          }
          break;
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
      await finishNotionSync(input, errorCode);
      return { status: "error", errorCode };
    }
  }
  return delay === null
    ? continueAsNew<typeof notionSyncWorkflow>(input, state)
    : continueAsNew<typeof notionSyncWorkflow>(input, state, delay);
}
