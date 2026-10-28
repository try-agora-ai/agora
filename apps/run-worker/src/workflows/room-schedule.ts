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
import { currentTraceparent, inTraceparent, recordRunPhase } from "@agora/telemetry/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
  allHandlersFinished,
  condition,
  continueAsNew,
  defineQuery,
  defineSignal,
  getExternalWorkflowHandle,
  ParentClosePolicy,
  patched,
  proxyLocalActivities,
  setHandler,
  startChild,
  workflowInfo,
} from "@temporalio/workflow";
import type { RunActivities } from "../activities/index.ts";
import { ScheduledRuns, type ScheduleState } from "./scheduled-runs.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });

const enqueueRun = defineSignal<[RunRequest]>(ENQUEUE_RUN_SIGNAL);
// The run's id and the number of its wait for an approval, from 1: a copy or a late one is told from the next wait.
const runParked = defineSignal<[string, number]>(RUN_PARKED_SIGNAL);
const runResume = defineSignal<[string, number]>(RUN_RESUME_SIGNAL);
const runFinished = defineSignal<[string]>(RUN_FINISHED_SIGNAL);
const scheduledRuns = defineQuery<string[]>(SCHEDULED_RUNS_QUERY);

/**
 * #383, the review's first round: the schedule asks the runs it no longer hears ending whether they are still open.
 * The run has no handler for it: Temporal keeps it unread, and only whether it reached an open execution counts.
 */
const SCHEDULE_CHECK_SIGNAL = "scheduleCheck";

/**
 * #383, the review's first round: the schedule checks, on a timer, the active runs that are not its children. The
 * executions recorded before it set no timer.
 */
const CHECK_PATCH = "room-schedule-check-383";

/**
 * #383, the review's second round: the schedule checks those runs whenever it holds one, not only while another run
 * waits for a place. A request that arrives while it waits wakes no timer: before, it waited with none, and the agent
 * of a run terminated meanwhile stayed busy for good. The executions recorded before keep checking as they did.
 */
const CHECK_ALWAYS_PATCH = "room-schedule-check-always-383";

/**
 * #383, the review's third round: the check is due at a fixed instant, kept across the waits and the continuations,
 * not `roomScheduleCheckMs` after each wait began. Before, every request that woke the schedule started the wait over,
 * and another agent asked more often than that put the check off for good. The executions recorded before keep
 * waiting the whole interval each time.
 */
const CHECK_DEADLINE_PATCH = "room-schedule-check-deadline-383";

const EMPTY: ScheduleState = { waiting: [], resuming: [], active: [], parked: [] };

/**
 * The schedule of the runs of one Room (#383, ADR-0066), in place of the queue of each agent (ADR-0034). Every run
 * enters through it, by signal-with-start, and it starts a run as a child with the run's id, refusing a duplicate, when
 * two rules allow: one run working for each agent, and fewer than `roomMaxActiveRuns` working in the Room. Requests
 * start in the order they came, each one as soon as its agent and the Room allow, so an agent's queue does not hold up
 * another agent's. A run that goes to wait for an approval (`runParked`) frees its agent and its place; when its
 * decision comes (`runResume`), it goes ahead of every waiting run and gets `slotGranted` once the rules allow. Each
 * signal is a transition of the run's one state in the schedule (`ScheduledRuns`): a copy or a late one changes
 * nothing.
 *
 * A run frees its place when it ends: the schedule hears the end of a child of its current execution, and the run tells
 * it too (`runFinished`). A run started before the schedule continued as new is no longer its child: if it ends by
 * force, with no `runFinished`, the schedule finds it closed by checking it every `roomScheduleCheckMs` while it holds
 * such a run. `checkAt`, by the workflow's clock, is when the next check is due: a continuation carries it.
 */
export async function roomScheduleWorkflow(state: ScheduleState = EMPTY, checkAt?: number): Promise<void> {
  const runs = new ScheduledRuns(state);
  // The runs this execution started and has not seen end: the only ones whose end it hears.
  const children = new Set<string>();

  setHandler(enqueueRun, (request) => {
    // ADR-0033: the run starts in the trace of the request that sent it, not of the one that opened the schedule.
    const traceparent = currentTraceparent();
    runs.enqueue(traceparent === undefined ? { request } : { request, traceparent });
  });
  setHandler(runParked, (runId, park) => runs.park(runId, park));
  setHandler(runResume, (runId, park) => runs.resume(runId, park));
  setHandler(runFinished, (runId) => runs.release(runId));
  // ADR-0034: what the sweep asks before launching a queued run again, as a waiting run has no workflow yet.
  setHandler(scheduledRuns, () => runs.ids());

  const checks = patched(CHECK_PATCH);
  const checksAlways = checks && patched(CHECK_ALWAYS_PATCH);
  const checksOnTime = checksAlways && patched(CHECK_DEADLINE_PATCH);
  const { roomMaxActiveRuns, roomScheduleCheckMs } = await runSettings();
  const ready = () => runs.next(roomMaxActiveRuns) !== undefined || runs.idle();
  const toCheck = () => {
    if (checksAlways || (checks && runs.blocked(roomMaxActiveRuns))) return runs.unheard(children);
    return [];
  };
  /** Waits until a run can move, or the check is due: false when the check is due. */
  const untilReadyOrCheck = async () => {
    if (!checksOnTime) return condition(ready, roomScheduleCheckMs);
    // Date.now() is the workflow's clock here: the time of the task, the same in a replay.
    checkAt ??= Date.now() + roomScheduleCheckMs;
    const left = checkAt - Date.now();
    // Due already, as a woken schedule finds it once requests kept it from the timer: it checks before anything else.
    return left > 0 && condition(ready, left);
  };

  for (;;) {
    // Started by signal-with-start: the first run is in the same task as the start, delivered with it.
    const unheard = toCheck();
    if (unheard.length === 0) {
      // Nothing to check: the next run to check gets a whole interval.
      checkAt = undefined;
      await condition(ready);
    } else if (!(await untilReadyOrCheck())) {
      checkAt = undefined;
      await Promise.all(unheard.map((runId) => checkStillOpen(runId, () => runs.release(runId))));
      continue;
    }
    const chosen = runs.next(roomMaxActiveRuns);
    // Nothing waits, works or is parked: the schedule ends, and the next run starts it again. A run that arrives as it
    // ends is not lost: Temporal refuses to close a workflow with a signal it has not seen yet.
    if (chosen === undefined) return;
    runs.take(chosen);
    if ("resume" in chosen) {
      const { runId, park } = chosen.resume;
      // #386, the review's first round of #447: with the number of the wait it ends, which the run waits for. A
      // signal's arguments are not part of a replay's check, so an execution from before replays with them.
      await getExternalWorkflowHandle(runWorkflowId(runId))
        .signal(SLOT_GRANTED_SIGNAL, park)
        // The run is gone (stopped, ended): its place is free again.
        .catch(() => runs.release(runId));
    } else {
      const { request, traceparent } = chosen.start;
      const started = await inTraceparent(traceparent, startRun)(request);
      if (started) {
        children.add(request.runId);
        const ended = () => {
          children.delete(request.runId);
          runs.release(request.runId);
        };
        void started.ended.then(ended, ended);
      } else {
        // Started already, maybe finished already: it is not this schedule's to hold.
        runs.release(request.runId);
      }
    }
    if (workflowInfo().continueAsNewSuggested) {
      await condition(allHandlersFinished);
      if (checksOnTime) await continueAsNew<typeof roomScheduleWorkflow>(runs.state(), checkAt);
      await continueAsNew<typeof roomScheduleWorkflow>(runs.state());
    }
  }
}

/** Signals the run's workflow; one that is closed, which the signal does not reach, is `gone`. */
async function checkStillOpen(runId: string, gone: () => void): Promise<void> {
  await getExternalWorkflowHandle(runWorkflowId(runId)).signal(SCHEDULE_CHECK_SIGNAL).catch(gone);
}

/**
 * Starts the run's workflow with the run's id, refusing a duplicate: its end, or undefined when it was started
 * already.
 */
async function startRun(request: RunRequest): Promise<{ ended: Promise<unknown> } | undefined> {
  const selectedAt = Date.now();
  try {
    const child = await startChild(RUN_WORKFLOW, {
      workflowId: runWorkflowId(request.runId),
      args: [request],
      // With Temporal's default, a second start after the run finished would run the agent and pay again.
      workflowIdReusePolicy: "REJECT_DUPLICATE",
      // The run outlives the schedule's execution: it continues as new, and the run tells it when it ends.
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
    recordRunPhase("run.schedule_to_child", runWorkflowId(request.runId), selectedAt, Date.now());
    return { ended: child.result() };
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    return undefined;
  }
}
