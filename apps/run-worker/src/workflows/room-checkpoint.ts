import { continueAsNew, proxyActivities, sleep, workflowInfo } from "@temporalio/workflow";
import type { CheckpointRequest, createCheckpointActivities } from "../activities/room-checkpoint.ts";
import type { createMemoryActivities } from "../activities/room-memory.ts";

const { inspectRoomCheckpoint, publishRoomCheckpoint, maintainRoomMemory } = proxyActivities<
  ReturnType<typeof createCheckpointActivities> & ReturnType<typeof createMemoryActivities>
>({ startToCloseTimeout: "5 minutes", retry: { initialInterval: "10 seconds", maximumInterval: "5 minutes" } });

/** ADR-0116: one workflow per workspace/Room, content stays inside activities, admission precedes continuity. */
export async function roomCheckpoint(input: CheckpointRequest): Promise<void> {
  for (;;) {
    const work = await inspectRoomCheckpoint(input);
    if (!work) return;
    if (work.delayMs > 0) {
      await sleep(Math.min(work.delayMs, 60_000));
    } else {
      let cursor = work.maintenanceThroughSeq;
      do {
        const throughSeq = Math.min(cursor + 500, work.throughSeq);
        const maintained = await maintainRoomMemory({ ...input, throughSeq });
        if (maintained.status === "room_not_found" || maintained.status === "room_archived") return;
        if (maintained.status === "memory_off") break;
        cursor = throughSeq;
      } while (cursor < work.throughSeq);
      const published = await publishRoomCheckpoint({ ...input, throughSeq: work.throughSeq });
      if (published.status !== "published") return;
    }
    if (workflowInfo().continueAsNewSuggested || workflowInfo().historyLength > 2000)
      await continueAsNew<typeof roomCheckpoint>(input);
  }
}
