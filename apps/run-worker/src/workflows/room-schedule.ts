import {
  ENQUEUE_RUN_SIGNAL,
  RUN_FINISHED_SIGNAL,
  RUN_PARKED_SIGNAL,
  RUN_RESUME_SIGNAL,
  RUN_WORKFLOW,
  type RunRequest,
  runWorkflowId,
  SCHEDULED_RUNS_QUERY,
  SLOT_GRANTED_SIGNAL,
} from "@agora/contracts";
import { currentTraceparent, inTraceparent } from "@agora/telemetry/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
  allHandlersFinished,
  condition,
  continueAsNew,
  defineQuery,
  defineSignal,
  getExternalWorkflowHandle,
  ParentClosePolicy,
  proxyLocalActivities,
  setHandler,
  startChild,
  workflowInfo,
} from "@temporalio/workflow";
import type { RunActivities } from "../activities/index.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });

const enqueueRun = defineSignal<[RunRequest]>(ENQUEUE_RUN_SIGNAL);
const runParked = defineSignal<[string]>(RUN_PARKED_SIGNAL);
const runResume = defineSignal<[string]>(RUN_RESUME_SIGNAL);
const runFinished = defineSignal<[string]>(RUN_FINISHED_SIGNAL);
const scheduledRuns = defineQuery<string[]>(SCHEDULED_RUNS_QUERY);

/** A run waiting for its first start, with the W3C traceparent of the request that sent it (#196). */
type Waiting = { request: RunRequest; traceparent?: string };

/** A run the schedule already started, by its id and its agent's. */
type Held = { runId: string; agentId: string };

/**
 * What the schedule continues as new with: ids and each waiting request's traceparent, nothing else. `resuming` are
 * parked runs whose decision came, ahead of `waiting`; `active` hold a place; `parked` wait for an approval.
 */
export type ScheduleState = { waiting: Waiting[]; resuming: Held[]; active: Held[]; parked: Held[] };

const EMPTY: ScheduleState = { waiting: [], resuming: [], active: [], parked: [] };

/**
 * The schedule of the runs of one Room (#383, ADR-0063), in place of the queue of each agent (ADR-0034). Every run
 * enters through it, by signal-with-start, and it starts a run as a child with the run's id, refusing a duplicate, when
 * two rules allow: one run working for each agent, and fewer than `roomMaxActiveRuns` working in the Room. Requests
 * start in the order they came, each one as soon as its agent and the Room allow, so an agent's queue does not hold up
 * another agent's. A run that goes to wait for an approval (`runParked`) frees its agent and its place; when its
 * decision comes (`runResume`), it goes ahead of every waiting run and gets `slotGranted` once the rules allow. A run
 * frees its place when it ends: the schedule hears the end of a child it started, and the run tells it too
 * (`runFinished`), as a child started before the schedule continued as new is no longer its child to hear.
 */
export async function roomScheduleWorkflow(state: ScheduleState = EMPTY): Promise<void> {
  const waiting = [...state.waiting];
  let resuming = [...state.resuming];
  const active = new Map(state.active.map(({ runId, agentId }) => [runId, agentId]));
  const parked = new Map(state.parked.map(({ runId, agentId }) => [runId, agentId]));

  const known = (runId: string) =>
    active.has(runId) ||
    parked.has(runId) ||
    resuming.some((held) => held.runId === runId) ||
    waiting.some(({ request }) => request.runId === runId);
  const release = (runId: string) => {
    active.delete(runId);
    parked.delete(runId);
    resuming = resuming.filter((held) => held.runId !== runId);
  };

  setHandler(enqueueRun, (request) => {
    // ADR-0034: the sweep and a resend launch a queued run again; one the schedule holds already is not added twice.
    if (known(request.runId)) return;
    // ADR-0033: the run starts in the trace of the request that sent it, not of the one that opened the schedule.
    const traceparent = currentTraceparent();
    waiting.push(traceparent === undefined ? { request } : { request, traceparent });
  });
  setHandler(runParked, (runId) => {
    const agentId = active.get(runId);
    if (agentId === undefined) return;
    active.delete(runId);
    parked.set(runId, agentId);
  });
  setHandler(runResume, (runId) => {
    const agentId = parked.get(runId);
    if (agentId === undefined) return;
    parked.delete(runId);
    resuming.push({ runId, agentId });
  });
  setHandler(runFinished, release);
  // ADR-0034: what the sweep asks before launching a queued run again, as a waiting run has no workflow yet.
  setHandler(scheduledRuns, () => [
    ...waiting.map(({ request }) => request.runId),
    ...resuming.map(({ runId }) => runId),
    ...active.keys(),
    ...parked.keys(),
  ]);

  const { roomMaxActiveRuns } = await runSettings();

  /** The next run the rules allow: a resuming one first, then the waiting ones in order. */
  const next = (): { resume: Held } | { start: Waiting } | undefined => {
    if (active.size >= roomMaxActiveRuns) return undefined;
    const busy = new Set(active.values());
    const resume = resuming.find(({ agentId }) => !busy.has(agentId));
    if (resume) return { resume };
    const start = waiting.find(({ request }) => !busy.has(request.agentId));
    return start ? { start } : undefined;
  };
  const idle = () => waiting.length === 0 && resuming.length === 0 && active.size === 0 && parked.size === 0;

  for (;;) {
    // Started by signal-with-start: the first run is in the same task as the start, delivered with it.
    await condition(() => next() !== undefined || idle());
    const chosen = next();
    // Nothing waits, works or is parked: the schedule ends, and the next run starts it again. A run that arrives as it
    // ends is not lost: Temporal refuses to close a workflow with a signal it has not seen yet.
    if (chosen === undefined) return;
    if ("resume" in chosen) {
      const { runId, agentId } = chosen.resume;
      resuming = resuming.filter((held) => held.runId !== runId);
      active.set(runId, agentId);
      await getExternalWorkflowHandle(runWorkflowId(runId))
        .signal(SLOT_GRANTED_SIGNAL)
        // The run is gone (stopped, ended): its place is free again.
        .catch(() => release(runId));
    } else {
      const { request, traceparent } = chosen.start;
      waiting.splice(waiting.indexOf(chosen.start), 1);
      active.set(request.runId, request.agentId);
      const started = await inTraceparent(traceparent, startRun)(request);
      if (started) {
        void started.ended.then(
          () => release(request.runId),
          () => release(request.runId),
        );
      } else {
        // Started already, maybe finished already: it is not this schedule's to hold.
        release(request.runId);
      }
    }
    if (workflowInfo().continueAsNewSuggested) {
      await condition(allHandlersFinished);
      await continueAsNew<typeof roomScheduleWorkflow>({
        waiting,
        resuming,
        active: [...active].map(([runId, agentId]) => ({ runId, agentId })),
        parked: [...parked].map(([runId, agentId]) => ({ runId, agentId })),
      });
    }
  }
}

/**
 * Starts the run's workflow with the run's id, refusing a duplicate: its end, or undefined when it was started
 * already.
 */
async function startRun(request: RunRequest): Promise<{ ended: Promise<unknown> } | undefined> {
  try {
    const child = await startChild(RUN_WORKFLOW, {
      workflowId: runWorkflowId(request.runId),
      args: [request],
      // With Temporal's default, a second start after the run finished would run the agent and pay again.
      workflowIdReusePolicy: "REJECT_DUPLICATE",
      // The run outlives the schedule's execution: it continues as new, and the run tells it when it ends.
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
    return { ended: child.result() };
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    return undefined;
  }
}
