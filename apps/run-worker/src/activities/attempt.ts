import { Context } from "@temporalio/activity";

/**
 * #1338: the attempt of the activity running now, unique within its workflow's history, as the model's turn names
 * its own (ADR-0148): Temporal's execution of the workflow, the activity in it and its attempt. A replay runs no
 * activity, and each new attempt is a new name. Undefined outside an activity (a test calling it directly): the
 * domain then names the execution with a fresh id.
 */
export function currentAttempt(): string | undefined {
  let info: Context["info"];
  try {
    info = Context.current().info;
  } catch {
    return undefined;
  }
  return info.workflowExecution === undefined
    ? undefined
    : `${info.workflowExecution.runId}:${info.activityId}:${info.attempt}`;
}
