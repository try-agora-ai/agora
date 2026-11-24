import { inspectRoomCheckpoint, publishRoomCheckpoint } from "@agora/domain";
import { ApplicationFailure } from "@temporalio/common";
import { currentAttempt } from "./attempt.ts";
import type { ActivityDeps } from "./index.ts";
export type CheckpointRequest = { workspaceId: string; roomId: string };
export function createCheckpointActivities(
  deps: Pick<ActivityDeps, "db" | "clock" | "logger" | "billing" | "agentRuntime">,
) {
  const actor = (input: CheckpointRequest) => ({ ...input, type: "room_memory" as const });
  return {
    async inspectRoomCheckpoint(input: CheckpointRequest) {
      try {
        return await inspectRoomCheckpoint(deps, actor(input));
      } catch {
        throw ApplicationFailure.retryable("Room checkpoint inspection unavailable", "CheckpointUnavailable");
      }
    },
    async publishRoomCheckpoint(input: CheckpointRequest & { throughSeq: number }) {
      try {
        const result = await publishRoomCheckpoint(deps, actor(input), input.throughSeq, currentAttempt());
        if (result.ok) return { status: "published" as const, ...result.value };
        if (["model_unavailable", "stale_batch", "maintenance_pending"].includes(result.error.code))
          throw ApplicationFailure.retryable("Room checkpoint requires retry", result.error.code);
        return { status: result.error.code, processedThroughSeq: null };
      } catch {
        throw ApplicationFailure.retryable("Room checkpoint publication unavailable", "CheckpointUnavailable");
      }
    },
  };
}
