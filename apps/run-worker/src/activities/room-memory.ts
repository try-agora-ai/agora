import { maintainRoomMemory } from "@agora/domain";
import { ApplicationFailure } from "@temporalio/common";
import { currentAttempt } from "./attempt.ts";
import type { ActivityDeps } from "./index.ts";

/** ADR-0116: only ids and coverage cross Temporal; all Room/model content stays in the activity. */
export type RoomMemoryMaintenanceRequest = { workspaceId: string; roomId: string; throughSeq: number };

export function createMemoryActivities(
  deps: Pick<ActivityDeps, "db" | "redis" | "clock" | "logger" | "billing" | "agentRuntime" | "memoryMaintenanceModel">,
) {
  return {
    async maintainRoomMemory(input: RoomMemoryMaintenanceRequest) {
      const result = await maintainRoomMemory(
        deps,
        { type: "room_memory", workspaceId: input.workspaceId, roomId: input.roomId },
        // #1338: the step's attempt keys its calls' usage events.
        { throughSeq: input.throughSeq, attempt: currentAttempt() },
      ).catch(() => {
        // Provider/driver errors can contain message text; never serialize them into workflow history.
        throw ApplicationFailure.retryable("Room memory maintenance failed", "MemoryMaintenanceUnavailable");
      });
      if (result.ok) return { ...result.value, status: "processed" as const };
      const { code } = result.error;
      if (code === "model_unavailable" || code === "stale_batch")
        throw ApplicationFailure.retryable("Room memory maintenance requires retry", code);
      if (code === "invalid_range" || code === "batch_too_large")
        throw ApplicationFailure.nonRetryable("Invalid Room memory maintenance range", code);
      return { status: code, admitted: 0, replayed: false, processedThroughSeq: null };
    },
  };
}
