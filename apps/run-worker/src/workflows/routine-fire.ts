import type { RoutineFireRequest } from "@agora/contracts";
import { proxyActivities, workflowInfo } from "@temporalio/workflow";
import type { RoutineActivities } from "../activities/routines.ts";

// ADR-0117: what a Routine's Temporal Schedule starts at each firing. The workflow's id, which the schedule makes from
// the Routine and the scheduled time, is the firing's key: a retried activity, or a workflow started twice for one
// time, sends one request.
const { fireScheduledRoutine } = proxyActivities<RoutineActivities>({
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 5 },
});

export async function routineFireWorkflow(request: RoutineFireRequest): Promise<string> {
  return fireScheduledRoutine({ ...request, firingKey: workflowInfo().workflowId });
}
