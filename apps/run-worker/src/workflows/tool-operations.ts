import { proxyActivities } from "@temporalio/workflow";
import type { ToolActivities } from "../activities/tool-operations.ts";

// #642 (ADR-0077, D4): the API's question for the operations of a Tool connected by OAuth, answered by the activity
// that reads the token. One attempt: the Owner, who waits for the answer, tries again.
const { listToolOperations } = proxyActivities<ToolActivities>({
  startToCloseTimeout: "45 seconds",
  retry: { maximumAttempts: 1 },
});

export async function toolOperationsWorkflow(
  input: Parameters<ToolActivities["listToolOperations"]>[0],
): ReturnType<ToolActivities["listToolOperations"]> {
  return listToolOperations(input);
}
