import type { RunRequest } from "@agora/contracts";
import { ActivityCancellationType, proxyActivities, proxyLocalActivities } from "@temporalio/workflow";
import type { RunActivities, RunEnd } from "../activities/index.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });
const { markRunWorking, postReply, endRun } = proxyActivities<RunActivities>({ startToCloseTimeout: "30 seconds" });

/**
 * One run of an agent (#18, #19): working, the model's turn, then the reply posted whole, once, or the run ended
 * without posting when whoever asked can no longer read the Room or the agent left it. Its id is the run's (`run_…`).
 * The reply is held in the run's state, here, until it is posted: nothing of it reaches the Room before.
 */
export async function agentRunWorkflow(request: RunRequest): Promise<RunEnd> {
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
  const generated = await generateReply(request);
  if (generated.kind === "ended") return endRun(request, generated.outcome);
  return postReply(request, generated.text);
}
