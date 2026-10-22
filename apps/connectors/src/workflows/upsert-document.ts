import { ActivityFailure, ApplicationFailure, proxyActivities, TimeoutFailure } from "@temporalio/workflow";
import type { UpsertActivities } from "../activities/index.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";

/** How the upsert ended, as the workflow returns it: never the document. */
type UpsertWorkflowResult =
  | { status: "indexed" | "truncated"; textBytes: number }
  | { status: "superseded" }
  | { status: "failed"; failureCode: string };

/**
 * One document on its way to the Core (#244, DEC-053). The workflow carries only ids: the activity reads the payload
 * from the object storage, so the text never enters Temporal's history. A failure for now (the Core down, a 5xx) is
 * retried, the wait doubling each time up to the ceiling; one the Core will repeat (a refusal) is not.
 */
export async function upsertDocumentWorkflow(input: UpsertWorkflowInput): Promise<UpsertWorkflowResult> {
  const { sendUpsert } = proxyActivities<UpsertActivities>({
    startToCloseTimeout: "5 minutes",
    retry: {
      initialInterval: input.retry.initialMs,
      backoffCoefficient: 2,
      maximumInterval: input.retry.maxMs,
      maximumAttempts: input.retry.maxAttempts,
    },
  });
  // Only writes the end to the queue's own database: retried until it does.
  const { failUpsert } = proxyActivities<UpsertActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  try {
    return await sendUpsert(input);
  } catch (error) {
    if (!(error instanceof ActivityFailure)) throw error;
    const failureCode = failureCodeOf(error.cause);
    await failUpsert(input, failureCode);
    return { status: "failed", failureCode };
  }
}

/** The reason the last attempt gave, by code. */
function failureCodeOf(cause: Error | undefined): string {
  if (cause instanceof ApplicationFailure && cause.type) return cause.type;
  if (cause instanceof TimeoutFailure) return "core_timeout";
  return "unknown";
}
