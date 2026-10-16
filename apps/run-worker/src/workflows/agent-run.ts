import type { RunRequest } from "@agora/contracts";
import { ActivityCancellationType, proxyActivities, proxyLocalActivities } from "@temporalio/workflow";
import type { RunActivities, RunReply } from "../activities/index.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });
const { markRunWorking, markRunDone } = proxyActivities<RunActivities>({ startToCloseTimeout: "30 seconds" });

/**
 * One run of an agent (#18): working, the model's turn, done. Its id is the run's (`run_…`). It returns the reply
 * for the step that posts it, which comes with #19.
 */
export async function agentRunWorkflow(request: RunRequest): Promise<RunReply> {
  const settings = await runSettings();
  const { generateReply } = proxyActivities<RunActivities>({
    startToCloseTimeout: settings.modelTimeoutMs,
    heartbeatTimeout: settings.heartbeatTimeoutMs,
    // The workflow waits for the activity to confirm the cancellation: the call to the model has stopped by then.
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    // Temporal's default has no limit; every retry generates again and is paid again (#18, item 11).
    retry: { maximumAttempts: settings.modelMaxAttempts },
  });
  await markRunWorking(request);
  const reply = await generateReply(request);
  await markRunDone(request);
  return reply;
}
