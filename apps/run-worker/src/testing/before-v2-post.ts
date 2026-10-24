import type { RunRequest } from "@agora/contracts";
import { proxyActivities } from "@temporalio/workflow";

/**
 * A workflow for the tests only: it schedules `postGatedReply` with the arguments the run's workflow gave it before
 * `postGatedReplyV2`, as an activity scheduled before the deploy reaches the new worker. One attempt, so a worker that
 * cannot read them fails the test instead of retrying it.
 */
export async function postGatedReplyBeforeV2(
  request: RunRequest,
  text: string,
  sources: unknown[],
  redoCount: number,
): Promise<unknown> {
  const { postGatedReply } = proxyActivities<{
    postGatedReply(request: RunRequest, text: string, sources: unknown[], redoCount: number): Promise<unknown>;
  }>({ startToCloseTimeout: "30 seconds", retry: { maximumAttempts: 1 } });
  return postGatedReply(request, text, sources, redoCount);
}
