import type { RunRequest } from "@agora/contracts";
import type { RunFailure } from "@agora/domain";
import {
  ActivityCancellationType,
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  isCancellation,
  proxyActivities,
  proxyLocalActivities,
  TimeoutFailure,
} from "@temporalio/workflow";
import type { RunActivities, RunEnd } from "../activities/index.ts";
import { MODEL_REFUSED, MODEL_UNAVAILABLE } from "./model-failure.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });
const { markRunWorking, postReply, endRun } = proxyActivities<RunActivities>({ startToCloseTimeout: "30 seconds" });

/**
 * One run of an agent (#18, #19): working, the model's turn, then the reply posted whole, once, or the run ended
 * without posting when whoever asked can no longer read the Room or the agent left it. Its id is the run's (`run_…`).
 * The reply is held in the run's state, here, until it is posted: nothing of it reaches the Room before.
 *
 * #20: the run always ends on its own. At one of its limits it posts nothing and ends limit_reached; when the model
 * keeps failing, refuses, or the model's turn outlasts the run's total time, it posts nothing and ends failed.
 */
export async function agentRunWorkflow(request: RunRequest): Promise<RunEnd> {
  const settings = await runSettings();
  const { generateReply } = proxyActivities<RunActivities>({
    startToCloseTimeout: settings.modelTimeoutMs,
    heartbeatTimeout: settings.heartbeatTimeoutMs,
    // The workflow waits for the activity to confirm the cancellation: the call to the model has stopped by then.
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    // Temporal's default has no limit; every retry generates again and is paid again (#18, item 11). #20 decision:
    // the wait doubles from its initial value.
    retry: {
      maximumAttempts: settings.modelMaxAttempts,
      initialInterval: settings.modelRetryInitialMs,
      backoffCoefficient: 2,
    },
  });
  await markRunWorking(request);
  let generated: Awaited<ReturnType<typeof generateReply>>;
  try {
    // #20, item 6: the safety net. Past the run's total time the scope is cancelled, and the call to the model with it.
    generated = await CancellationScope.withTimeout(settings.maxDurationMs, () => generateReply(request));
  } catch (error) {
    const failure = failureOf(error);
    if (failure === undefined) throw error;
    return endRun(request, failure);
  }
  if (generated.kind === "ended") return endRun(request, generated.outcome);
  // #20: a run at one of its limits posts nothing; the Room sees it stopped.
  if (generated.kind === "limit_reached") return endRun(request, generated.limit);
  return postReply(request, generated.text);
}

/**
 * Why the model's turn failed, from what Temporal reports once it stops retrying; undefined when the run is not to
 * end failed: the workflow itself was cancelled (left for #37), or the run is gone.
 */
function failureOf(error: unknown): RunFailure | undefined {
  if (isCancellation(error)) {
    // Only the safety net's timer cancels the scope while the workflow is not cancelled.
    return CancellationScope.current().consideredCancelled ? undefined : "timeout";
  }
  if (!(error instanceof ActivityFailure)) return undefined;
  const cause = error.cause;
  // The activity's own time ran out on its last attempt, or its worker stopped answering on every one.
  if (cause instanceof TimeoutFailure) return "timeout";
  if (!(cause instanceof ApplicationFailure)) return "unexpected_error";
  if (cause.type === MODEL_REFUSED) return "model_refused";
  if (cause.type === MODEL_UNAVAILABLE) return "model_unavailable";
  if (cause.type === "run_not_found") return undefined;
  return "unexpected_error";
}
