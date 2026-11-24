import { RUN_TASK_QUEUE, toPublicId } from "@agora/contracts";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import type { ChatTurnLauncher } from "../../ports/chat-turn-launcher.ts";
import { type TemporalOptions, temporalClient } from "./short-workflow.ts";

/**
 * #1328: the turn of a message as a workflow of its own, by the message's id: a resend of the message starts nothing
 * again, so two turns never answer one message. The API does not wait for it: the message is posted already.
 */
export function createTemporalChatTurnLauncher(options: TemporalOptions): ChatTurnLauncher {
  const client = temporalClient(options);
  return {
    async launch(input) {
      try {
        await client.workflow.start("chatTurnWorkflow", {
          workflowId: `chat-turn-${toPublicId("room", input.roomId)}-${input.seq}`,
          taskQueue: RUN_TASK_QUEUE,
          args: [input],
          workflowExecutionTimeout: "2 minutes",
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    close: () => client.connection.close(),
  };
}
