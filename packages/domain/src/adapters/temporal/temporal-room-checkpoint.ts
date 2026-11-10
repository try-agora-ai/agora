import { RUN_TASK_QUEUE, toPublicId } from "@agora/contracts";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { type TemporalOptions, temporalClient } from "./short-workflow.ts";

/** Discovery is an outbox sweep: repeating a start cannot create two Room writers. */
export function createTemporalRoomCheckpointLauncher(options: TemporalOptions) {
  const client = temporalClient(options);
  return {
    async launch(input: { workspaceId: string; roomId: string }) {
      try {
        await client.workflow.start("roomCheckpoint", {
          workflowId: `checkpoint-${toPublicId("workspace", input.workspaceId)}-${toPublicId("room", input.roomId)}`,
          taskQueue: RUN_TASK_QUEUE,
          args: [input],
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    close: () => client.connection.close(),
  };
}
