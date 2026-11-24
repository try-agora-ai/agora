import {
  ActivityFailure,
  continueAsNew,
  defineQuery,
  isCancellation,
  log,
  proxyActivities,
  setHandler,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";
import type { CheckpointRequest, createCheckpointActivities } from "../activities/room-checkpoint.ts";
import type { createMemoryActivities } from "../activities/room-memory.ts";

const { inspectRoomCheckpoint, publishRoomCheckpoint, maintainRoomMemory } = proxyActivities<
  ReturnType<typeof createCheckpointActivities> & ReturnType<typeof createMemoryActivities>
>({
  startToCloseTimeout: "5 minutes",
  retry: { initialInterval: "10 seconds", maximumInterval: "5 minutes", maximumAttempts: 5 },
});

type CheckpointStatus = { status: "running" } | { status: "failed"; reason: "attempts_exhausted" };
const checkpointStatus = defineQuery<CheckpointStatus>("checkpointStatus");

/** ADR-0116: one workflow per workspace/Room, content stays inside activities, admission precedes continuity. */
export async function roomCheckpoint(input: CheckpointRequest): Promise<void> {
  let status: CheckpointStatus = { status: "running" };
  setHandler(checkpointStatus, () => status);
  for (;;) {
    try {
      const work = await inspectRoomCheckpoint(input);
      if (!work) return;
      if (work.delayMs > 0) {
        await sleep(Math.min(work.delayMs, 60_000));
      } else {
        let cursor = work.maintenanceThroughSeq;
        // #1338: out of credits, a step stops before its next call to the model; the next inspection waits for them.
        // No `patched()`: a history from before this answer never holds `out_of_credits`, so it replays unchanged.
        let paused = false;
        do {
          const throughSeq = Math.min(cursor + 500, work.throughSeq);
          const maintained = await maintainRoomMemory({ ...input, throughSeq });
          if (maintained.status === "room_not_found" || maintained.status === "room_archived") return;
          if (maintained.status === "out_of_credits") {
            paused = true;
            break;
          }
          if (maintained.status === "memory_off") break;
          cursor = throughSeq;
        } while (cursor < work.throughSeq);
        if (!paused) {
          const published = await publishRoomCheckpoint({ ...input, throughSeq: work.throughSeq });
          if (published.status !== "published" && published.status !== "out_of_credits") return;
        }
      }
    } catch (error) {
      if (isCancellation(error) || !(error instanceof ActivityFailure)) throw error;
      status = { status: "failed", reason: "attempts_exhausted" };
      log.warn("Room checkpoint failed", { status: "failed", reason: "attempts_exhausted", retryAfterMs: 21_600_000 });
      await sleep("6 hours");
      status = { status: "running" };
    }
    if (workflowInfo().continueAsNewSuggested || workflowInfo().historyLength > 2000)
      await continueAsNew<typeof roomCheckpoint>(input);
  }
}
