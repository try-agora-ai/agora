import { ENQUEUE_RUN_SIGNAL, RUN_WORKFLOW, type RunRequest, runWorkflowId } from "@agora/contracts";
import { currentTraceparent, inCurrentTrace, inTraceparent } from "@agora/telemetry/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
  allHandlersFinished,
  condition,
  continueAsNew,
  defineSignal,
  ParentClosePolicy,
  setHandler,
  startChild,
  workflowInfo,
} from "@temporalio/workflow";

const enqueueRun = defineSignal<[RunRequest]>(ENQUEUE_RUN_SIGNAL);

/**
 * The queue of the runs of one agent in one Room (ADR-0034). Every run enters through it, by signal; the queue starts the run's
 * workflow with the run's id, refusing a duplicate, so a run enqueued again, even after it finished, runs nothing
 * again. In epic 1 nothing waits: each run starts as soon as it arrives, and runs of the same agent go side by side.
 */
export async function agentQueueWorkflow(
  waiting: RunRequest[] = [],
  traces: Record<string, string> = {},
): Promise<void> {
  // #196: a run still waiting when the queue continued as new starts in the trace of its request, carried as the
  // `traceparent` under the run's id. A queue continued before #196 carries none: its runs start in the queue's trace.
  const pending = waiting.map((request) => {
    const traceparent = traces[request.runId];
    return { request, traceparent, start: inTraceparent(traceparent, startRun) };
  });
  setHandler(enqueueRun, (request) => {
    // ADR-0033: the run starts in the trace of the request that sent it, not of the one that opened the queue.
    pending.push({ request, traceparent: currentTraceparent(), start: inCurrentTrace(startRun) });
  });
  // Started by signal-with-start: the first run is in the same task as the start, delivered right after this line.
  await condition(() => pending.length > 0);
  // An empty queue ends; the next run starts it again. A run that arrives as it ends is not lost: Temporal refuses to
  // close a workflow with a signal it has not seen yet, and the loop runs again with it.
  for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
    await next.start(next.request);
    if (workflowInfo().continueAsNewSuggested) {
      await condition(allHandlersFinished);
      // Only ids and each request's traceparent: no message, no name (#196).
      await continueAsNew<typeof agentQueueWorkflow>(
        pending.map(({ request }) => request),
        firstTraceparents(pending),
      );
    }
  }
}

/**
 * The traceparent of each waiting run, by its id, taken from the run's first request. A run sent again while it waits,
 * as a relaunch can (ADR-0034), starts in the trace of the first: the later start is the refused duplicate.
 */
function firstTraceparents(
  pending: { request: RunRequest; traceparent: string | undefined }[],
): Record<string, string> {
  const traces: Record<string, string> = {};
  const seen = new Set<string>();
  for (const { request, traceparent } of pending) {
    if (seen.has(request.runId)) continue;
    seen.add(request.runId);
    if (traceparent) traces[request.runId] = traceparent;
  }
  return traces;
}

/** Starts the run's workflow with the run's id, refusing a duplicate. */
async function startRun(request: RunRequest): Promise<void> {
  try {
    await startChild(RUN_WORKFLOW, {
      workflowId: runWorkflowId(request.runId),
      args: [request],
      // With Temporal's default, a second start after the run finished would run the agent and pay again.
      workflowIdReusePolicy: "REJECT_DUPLICATE",
      // The run outlives its queue: the queue only starts it.
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
  } catch (error) {
    // Started already, maybe finished already: the run is where it should be.
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
  }
}
