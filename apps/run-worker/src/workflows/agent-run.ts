import {
  APPROVAL_DECIDED_SIGNAL,
  RUN_FINISHED_SIGNAL,
  RUN_PARKED_SIGNAL,
  RUN_RESUME_SIGNAL,
  type RunRequest,
  roomScheduleWorkflowId,
  SLOT_GRANTED_SIGNAL,
  STOP_RUN_SIGNAL,
  toPublicId,
} from "@agora/contracts";
import type { RunFailure } from "@agora/domain";
import { recordRunPhase } from "@agora/telemetry/workflow";
import {
  ActivityCancellationType,
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  CancelledFailure,
  condition,
  defineSignal,
  getExternalWorkflowHandle,
  isCancellation,
  log,
  patched,
  proxyActivities,
  proxyLocalActivities,
  setHandler,
  sleep,
  TimeoutFailure,
  workflowInfo,
} from "@temporalio/workflow";
import type { RunActivities, RunEnd } from "../activities/index.ts";

/** #386: what a paused reply goes on from, as the activities take it (imported only as a type). */
type ResumedReply = NonNullable<Parameters<RunActivities["generateReplyV2"]>[1]["resume"]>;

import { MODEL_REFUSED, MODEL_STALLED, MODEL_UNAVAILABLE } from "./model-failure.ts";
import { OUTPUT_CHECK_ATTEMPTS, OUTPUT_CHECK_TIMEOUT } from "./output-check.ts";
import { cancelledReplyArgs, replyForPost } from "./reply-transport.ts";
import { RUN_REMOVED_FROM_QUEUE } from "./run-stop.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });
const localStart = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });
// ADR-0072: histories recorded before this patch keep the matching round trips.
const LOCAL_START_PATCH = "local-run-start-520";
const {
  markRunWorking,
  postReply,
  endRun,
  endCancelledRun,
  beginGeneration,
  beginRedoneGeneration,
  postGatedReply,
  postGatedReplyV2,
  postGatedReplyV3,
} = proxyActivities<RunActivities>({
  startToCloseTimeout: "30 seconds",
});

/**
 * #37 changed the steps of a run. The Run Worker is deployed on staging (#189): a run started before the change
 * replays the steps it started with, and every new one takes the #37 ones (skill `arquitetura`, "Decisões que podem
 * mudar"). The old steps go once no run started before the deploy is open.
 */
const RUN_OUTCOMES_PATCH = "run-outcomes-37";

/**
 * #305 changed them again: G0 before each generation, the post through the gate, and the redos. A run started before
 * the deploy keeps the #37 steps (`runBefore305`) until none is open.
 */
const PERMISSIONS_GATE_PATCH = "permissions-gate-305";

/**
 * #305, the review's first and second rounds: the post (`postGatedReplyV2`) and the partial text of a cancelled run
 * carry the version their generation's G0 answered, instead of the run's, which a later G0, or an attempt of one
 * Temporal gave up on, moves. A run started before keeps posting with the run's, by `postGatedReply`.
 */
const POST_VERSION_PATCH = "post-generation-version-305";

/**
 * #302 added the Output Checker's step after the post. A run started before it, replayed, ends right after its post,
 * as it did; the marker is written only when the step is about to run, so a run that does not score its reply keeps
 * the history it had.
 */
const OUTPUT_CHECK_PATCH = "output-check-302";

/**
 * #308 added G4 to the post and the log of audit to the redos: the post (`postGatedReplyV3`) says why the gate refused
 * it, a redone generation begins by recording the redo (`beginRedoneGeneration`), and a run whose last refusal was a
 * citation outside the Room ends `held_by_gate`. The marker is written at the first post or redo, so a run that ends
 * before either keeps the history it had; a run started before posts by `postGatedReplyV2`, which reads every refusal
 * as `permissions_changed`, and begins every generation by `beginGeneration`.
 */
const CITATION_GATE_PATCH = "citation-gate-308";

/**
 * #383: a run started by its Room's schedule tells the schedule when it ends, so its agent and its place in the Room
 * are free. The marker is written at the end, only by a run whose parent is the schedule: a run the agent's queue
 * started (ADR-0034), and one replayed from before, keeps the history it had.
 */
const SCHEDULE_PATCH = "room-schedule-383";

/**
 * #386: the model's turn pauses on a write (`generateReplyV2`), the run waits for the Room's decision and goes on. The
 * marker is written at a generation's start: a run from before generates by `generateReply`, whose writes only answer
 * that they need an approval, as they did.
 */
const APPROVAL_PATCH = "approval-386";

/**
 * #386, the review's first round of #447: each wait of the run for its place in the Room's schedule has its own
 * number, given only once a request opens it (one the gate refused opens none), and `slotGranted` answers that number.
 * Before, every request took a number and the run counted the grants: after a refused request, it waited for a grant
 * the schedule never sent. The marker is written when the run asks its first approval; a run from before keeps
 * counting.
 */
const APPROVAL_WAIT_PATCH = "approval-wait-386";

/**
 * #387: a person may stop the run (`stopRun`), and a run removed from the queue ends as its workflow starts. The marker
 * is written as the run's steps begin: a run from before does not stop, as a stop signal it got before the deploy
 * reached no handler then.
 */
const STOP_PATCH = "stop-387";

/** #387, review round 1: an old history still schedules its action after a stop during resumeAfterDecision. */
const STOP_EFFECTS_PATCH = "stop-effects-387";

/**
 * #1369 (ADR-0164): with as many Runs of the workspace working as its limit allows, the run waits queued and asks
 * again every `WORKSPACE_PLACE_CHECK`. The marker is written only when a run first waits: every other run keeps the
 * history it had.
 */
const WORKSPACE_LIMIT_PATCH = "workspace-working-limit-1369";
const WORKSPACE_PLACE_CHECK = "3 seconds";

const approvalDecided = defineSignal<[string]>(APPROVAL_DECIDED_SIGNAL);
const slotGranted = defineSignal<[park?: number]>(SLOT_GRANTED_SIGNAL);
const stopSignal = defineSignal(STOP_RUN_SIGNAL);

const { requestApproval, resumeAfterDecision, interruptAction, endStoppedRun } = proxyActivities<RunActivities>({
  startToCloseTimeout: "30 seconds",
});

const { checkReply } = proxyActivities<RunActivities>({
  startToCloseTimeout: OUTPUT_CHECK_TIMEOUT,
  retry: { maximumAttempts: OUTPUT_CHECK_ATTEMPTS },
});

/** #308: why the gate had a generation done again (the activities' `RedoReason`, which the workflow imports only as a type). */
type RedoReason = "permissions_changed" | "citation_outside_room";

/** The model's turn, as both versions of the run call it. */
function modelTurn(settings: Awaited<ReturnType<typeof runSettings>>) {
  const { generateReply, generateReplyV2, generateReplyV3 } = proxyActivities<RunActivities>({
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
  return { generateReply, generateReplyV2, generateReplyV3 };
}

/**
 * #386 (E5): the approved write, once: no retry, and a worker that stops answering is noticed by the heartbeat. The
 * write may take 60 s (E2).
 */
function actionStep(settings: Awaited<ReturnType<typeof runSettings>>) {
  const { executeAction } = proxyActivities<RunActivities>({
    startToCloseTimeout: "90 seconds",
    heartbeatTimeout: settings.heartbeatTimeoutMs,
    retry: { maximumAttempts: 1 },
  });
  return executeAction;
}

/**
 * One run of an agent (#18, #19): working, the model's turn, then the reply posted whole, once, or the run ended
 * without posting when whoever asked can no longer read the Room or the agent left it. Its id is the run's (`run_…`).
 * The reply is held in the run's state, here, until it is posted: nothing of it reaches the Room before.
 *
 * #20: the run always ends on its own. At one of its limits it posts nothing and ends limit_reached; when the model
 * keeps failing, refuses, or the model's turn outlasts the run's total time, it posts nothing and ends failed.
 *
 * #37: cancelled, the run posts what the agent had written, with the fixed notice, or nothing if it had written
 * nothing, and ends cancelled; the workflow ends cancelled too. The outcomes, in one table, are in ADR-0037.
 *
 * #305: each generation begins recording the version of the Room's permissions (G0), and the post enters only with
 * it (G5). When the Room's permissions changed, before a tool or at the post, the reply is generated again, up to
 * `permissionsMaxRedos` times, within the run's limits and total time; past them, the run ends failed with
 * `permissions_changed`, nothing posted.
 *
 * #308: the post also checks each citation against the Room's slices now (G4); one outside is redone the same way, and
 * a run whose last refusal was one ends failed with `held_by_gate`. Each redo is recorded as its generation begins.
 */
export async function agentRunWorkflow(request: RunRequest): Promise<RunEnd> {
  // #386: the decisions of the approvals this run asked for, and the places its Room's schedule gave back. Setting a
  // handler writes nothing to the history: a run from before keeps its own.
  setHandler(approvalDecided, (approvalId) => {
    heard.add(approvalId);
  });
  setHandler(slotGranted, (park) => {
    granted++;
    // A schedule from before answers with no number: it answers the wait the run is in.
    const wait = park ?? waitingFor;
    if (wait !== undefined) grants.add(wait);
  });
  // #387: heard whenever it comes; the run acts on it only from `STOP_PATCH` on.
  setHandler(stopSignal, () => {
    stopRequested = true;
    onStop?.();
  });
  try {
    return await runSteps(request);
  } finally {
    await tellSchedule(request);
  }
}

/**
 * #386: the approvals decided that the run heard of; the waits whose place its schedule gave back, and the one it is in
 * (`APPROVAL_WAIT_PATCH`); before that, how many times the schedule gave it back.
 */
const heard = new Set<string>();
const grants = new Set<number>();
let waitingFor: number | undefined;
let granted = 0;

/** #387: a person stopped the run; and what stops the step it is in, when the stop comes. */
let stopRequested = false;
let onStop: (() => void) | undefined;

/** #386: the run was started by its Room's schedule, which it tells when it parks and when it may go on. */
const scheduled = (request: RunRequest) => workflowInfo().parent?.workflowId === roomScheduleWorkflowId(request.roomId);

/** #386: tells the Room's schedule of the run's wait number `park`; a schedule that ended has nothing to hold. */
async function tellPark(
  request: RunRequest,
  signal: typeof RUN_PARKED_SIGNAL | typeof RUN_RESUME_SIGNAL,
  park: number,
) {
  await CancellationScope.nonCancellable(() =>
    getExternalWorkflowHandle(roomScheduleWorkflowId(request.roomId))
      .signal(signal, request.runId, park)
      .catch(() => undefined),
  );
}

/**
 * #383: the run ended, cancelled too: its Room's schedule frees its agent and its place. The schedule ended, or this
 * run was started before it (the agent's queue): nothing to tell.
 */
async function tellSchedule(request: RunRequest): Promise<void> {
  const schedule = roomScheduleWorkflowId(request.roomId);
  if (workflowInfo().parent?.workflowId !== schedule || !patched(SCHEDULE_PATCH)) return;
  await CancellationScope.nonCancellable(() =>
    getExternalWorkflowHandle(schedule)
      .signal(RUN_FINISHED_SIGNAL, request.runId)
      .catch(() => undefined),
  );
}

/** The run's steps, from #37 on, and the older ones for a run started before. */
async function runSteps(request: RunRequest): Promise<RunEnd> {
  if (!patched(RUN_OUTCOMES_PATCH)) return runBefore37(request);
  if (!patched(PERMISSIONS_GATE_PATCH)) return runBefore305(request);
  const stops = patched(STOP_PATCH);
  const startsLocally = patched(LOCAL_START_PATCH);
  const firstTaskAt = Date.now();
  /** #387: a person stopped the run, and it is one that stops. */
  const stopped = () => stops && stopRequested;
  /** #387: nothing of the reply is posted; an action under way ended before this is called. */
  const endStopped = () => settled(() => endStoppedRun(request));
  const carriesVersion = patched(POST_VERSION_PATCH);
  // #37: the text of a turn the workflow's cancellation stopped, posted once the run is cancelled; #305: with the
  // version its generation began with.
  let partial = "";
  let partialReplyId: string | undefined;
  let partialVersion: number | undefined;
  // #386: the approval the run waits for, while it waits.
  let parkedOn: string | undefined;
  try {
    const settings = await runSettings();
    const { generateReply, generateReplyV2, generateReplyV3 } = modelTurn(settings);
    if (!(await startWorking(request, stops, startsLocally))) return { outcome: "removed_from_queue" };
    if (startsLocally) recordRunPhase("run.task_to_working", toPublicId("run", request.runId), firstTaskAt, Date.now());
    // #20, item 6: the safety net, over the whole run: the generations redone (#305) share its total time. Past it,
    // the scope is cancelled, and the call to the model with it. #386 (E9): it stops while the run waits for an
    // approval, and goes on with the time that was left. #387: a stop cancels it too, and the run ends stopped.
    const net = new CancellationScope();
    if (stops) onStop = () => net.cancel();
    if (stopped()) net.cancel();
    const startTimer = (ms: number) => {
      const scope = new CancellationScope();
      void scope
        .run(() => sleep(ms))
        .then(
          () => net.cancel(),
          () => undefined,
        );
      return scope;
    };
    let timer = startTimer(settings.maxDurationMs);
    // Date.now() is the workflow's clock: the time of the task, the same in a replay.
    let timerFrom = Date.now();
    let timeLeft = settings.maxDurationMs;
    try {
      // #308: why the gate refused the generation before, which the next one records as it begins.
      let refusedFor: RedoReason | undefined;
      // #386: the paused reply the next generation goes on from, and how many waits for an approval the run opened.
      let resume: ResumedReply | undefined;
      let park = 0;
      for (let redoCount = 0; ; redoCount++) {
        let generated: Awaited<ReturnType<typeof generateReplyV3>>;
        // #305, G5: the version this generation began with, posted with its reply.
        let generatedWith: number | undefined;
        const redo = refusedFor === undefined ? undefined : { count: redoCount, reason: refusedFor };
        try {
          generated = await net.run(async () => {
            // #305, G0: each generation begins with the Room's version of its permissions recorded on the run.
            const begun =
              redo !== undefined && patched(CITATION_GATE_PATCH)
                ? await beginRedoneGeneration(request, redo)
                : await (startsLocally ? localStart.beginGeneration : beginGeneration)(request);
            // Before the patch, G0 answered nothing.
            if (carriesVersion) generatedWith = begun.permissionsVersion;
            if (!patched(APPROVAL_PATCH)) return generateReply(request, { keepPartial: true });
            if (startsLocally)
              return generateReplyV3(request, {
                keepPartial: true,
                firstTaskAt,
                ...(resume !== undefined && { resume }),
              });
            return generateReplyV2(request, { keepPartial: true, ...(resume !== undefined && { resume }) });
          });
          resume = undefined;
        } catch (error) {
          // #387: the stop cancelled the turn, or it failed as the stop came: the run ends stopped either way.
          if (stopped() && !workflowCancelled()) return await endStopped();
          const failure = failureOf(error);
          if (failure === undefined) throw error;
          return await settled(() => endRun(request, failure, lastHeartbeatOf(error), modelFailureReasonOf(error)));
        }
        // #387: whatever the turn returned, a reply whole or not, a pause or a limit, nothing of it reaches the Room.
        if (stopped()) return await endStopped();
        if (generated.kind === "cancelled") {
          // The safety net's timer stopped the turn while the workflow was not cancelled: the run ran out of time,
          // and what it wrote stays out of the Room, as for every failure (ADR-0036).
          if (!workflowCancelled()) return await settled(() => endRun(request, "timeout"));
          partial = generated.text;
          partialReplyId = generated.replyId;
          partialVersion = generatedWith;
          throw new CancelledFailure("The run was cancelled");
        }
        if (generated.kind === "ended") return await settled(() => endRun(request, generated.outcome));
        // #20: a run at one of its limits posts nothing; the Room sees it stopped.
        if (generated.kind === "limit_reached") return await settled(() => endRun(request, generated.limit));
        if (generated.kind === "approval_needed") {
          // #386 (E5): the reply paused on a write. Only a generation begun by G0 meets one.
          const permissionsVersion = generatedWith;
          if (permissionsVersion === undefined) throw unbegunGeneration();
          // The number of the wait this request opens; before the patch, every request took one.
          const numbered = patched(APPROVAL_WAIT_PATCH);
          const wait = park + 1;
          if (!numbered) park = wait;
          const asked = await settled(() =>
            requestApproval(request, { park: wait, permissionsVersion, action: generated.action }),
          );
          if ("outcome" in asked) return asked;
          if ("approvalId" in asked) {
            const { approvalId } = asked;
            park = wait;
            timer.cancel();
            timeLeft -= Date.now() - timerFrom;
            parkedOn = approvalId;
            if (scheduled(request)) await tellPark(request, RUN_PARKED_SIGNAL, park);
            // P9: nobody deciding in time counts as declined, by the same path; a decision that came first stands.
            // #387: a stop ends the wait, and the run, whose request is no longer needed.
            const expired = !(await condition(() => heard.has(approvalId) || stopped(), settings.approvalTtlMs));
            if (stopped()) return await endStopped();
            // E6: back to the schedule, ahead of the waiting runs, until it gives the run its place again.
            if (scheduled(request)) {
              await tellPark(request, RUN_RESUME_SIGNAL, park);
              if (numbered) {
                waitingFor = wait;
                await condition(() => grants.has(wait) || stopped());
                waitingFor = undefined;
              } else await condition(() => granted >= wait);
              // An action approved and not begun never begins.
              if (stopped()) return await endStopped();
            }
            const decision = await settled(() => resumeAfterDecision(request, { approvalId, expired }));
            // The activity CAS also fences a stop accepted after this check, before the Tool begins.
            if (patched(STOP_EFFECTS_PATCH) && stopped()) return await endStopped();
            parkedOn = undefined;
            timerFrom = Date.now();
            timer = startTimer(Math.max(timeLeft, 1));
            const result =
              decision.decision === "approved"
                ? (await act(request, settings, approvalId, permissionsVersion)).result
                : decision.result;
            // #1113 (ADR-0136): a decline with a reason makes the reply adapt to it. A history from before has no `adapt`
            // in the decision it recorded, and goes on as it did.
            // `arguments`, the declined request's, as its Tool got them, whatever the paused transcript kept; `reason`,
            // which a history from before the reason was recorded lacks.
            const adapt =
              decision.decision !== "approved" && decision.adapt === true
                ? {
                    arguments: generated.action.args,
                    ...(decision.reason !== undefined && { reason: decision.reason }),
                  }
                : undefined;
            resume = {
              transcript: generated.transcript,
              result,
              sources: generated.sources,
              permissionsVersion,
              ...(adapt !== undefined && { adapt }),
            };
            // Not a redo: the reply goes on, within the same limits. #387: a stop that came while the action ran
            // cancelled the safety net, so the next generation ends the run stopped before it begins.
            redoCount--;
            continue;
          }
          refusedFor = asked.redo;
        } else if (generated.kind === "permissions_changed") refusedFor = "permissions_changed";
        else {
          // #250: with what it cites; #305: through the gate, which may answer that the Room's permissions changed;
          // #308: or that the reply cites outside the Room's slices.
          const { text, sources = [] } = generated;
          const permissionsVersion = generatedWith;
          const posted = await settled(() =>
            permissionsVersion === undefined
              ? postGatedReply(request, text, sources, redoCount)
              : patched(CITATION_GATE_PATCH)
                ? postGatedReplyV3(request, replyForPost(generated, permissionsVersion), redoCount)
                : postGatedReplyV2(request, { text, sources, permissionsVersion }, redoCount),
          );
          if (!("redo" in posted)) {
            if (posted.outcome === "posted" && generated.lastTokenAt !== undefined) {
              recordRunPhase(
                "run.last_token_to_post",
                toPublicId("run", request.runId),
                generated.lastTokenAt,
                Date.now(),
              );
            }
            await scoreInShadow(request, settings, posted, sources);
            return posted;
          }
          refusedFor = posted.redo;
        }
        // #305 (P2 of epic #3): the Room's permissions changed while it worked, or (#308) the reply cited outside the
        // Room. The Room still sees the agent writing while the reply is generated again, within the same limits; past
        // the redos, nothing is posted.
        if (redoCount >= settings.permissionsMaxRedos) {
          const outcome = refusedFor === "citation_outside_room" ? "held_by_gate" : "permissions_changed";
          return await settled(() => endRun(request, outcome));
        }
      }
    } finally {
      timer.cancel();
      onStop = undefined;
    }
  } catch (error) {
    if (!isCancellation(error) || !workflowCancelled()) throw error;
    // #37, item 2: the workflow is cancelled, so its steps from here run where the cancellation does not reach. The
    // run may still be queued, cancelled before it started working.
    await CancellationScope.nonCancellable(async () => {
      // #386: cancelled while it waited for an approval, which nobody will now need: it expires, and the run works
      // again only to end. Stopping by a person (#387) cancels it instead.
      const waitedFor = parkedOn;
      if (waitedFor !== undefined) await resumeAfterDecision(request, { approvalId: waitedFor, expired: true });
      // #387: a run removed from the queue ended as it was removed.
      if (!(await startWorking(request, stops))) return;
      await endCancelledRun(...cancelledReplyArgs(request, partial, partialVersion, partialReplyId));
    });
    // The workflow ends cancelled, as Temporal was asked.
    throw error;
  }
}

/** The run's steps as #37 left them, for the runs started before #305 (`PERMISSIONS_GATE_PATCH`). */
async function runBefore305(request: RunRequest): Promise<RunEnd> {
  // #37: the text of a turn the workflow's cancellation stopped, posted once the run is cancelled.
  let partial = "";
  try {
    const settings = await runSettings();
    const { generateReply } = modelTurn(settings);
    await markRunWorking(request);
    let generated: Awaited<ReturnType<typeof generateReply>>;
    try {
      // #20, item 6: the safety net. Past the run's total time the scope is cancelled, and the call to the model with
      // it.
      generated = await CancellationScope.withTimeout(settings.maxDurationMs, () =>
        generateReply(request, { keepPartial: true }),
      );
    } catch (error) {
      const failure = failureOf(error);
      if (failure === undefined) throw error;
      return await settled(() => endRun(request, failure, lastHeartbeatOf(error), modelFailureReasonOf(error)));
    }
    if (generated.kind === "cancelled") {
      // The safety net's timer stopped the turn while the workflow was not cancelled: the run ran out of time, and
      // what it wrote stays out of the Room, as for every failure (ADR-0036).
      if (!workflowCancelled()) return await settled(() => endRun(request, "timeout"));
      partial = generated.text;
      throw new CancelledFailure("The run was cancelled");
    }
    if (generated.kind === "ended") return await settled(() => endRun(request, generated.outcome));
    // #20: a run at one of its limits posts nothing; the Room sees it stopped.
    if (generated.kind === "limit_reached") return await settled(() => endRun(request, generated.limit));
    // Only a generation begun by G0 meets a change of the Room's permissions (#305): not one of these runs.
    if (generated.kind === "permissions_changed") throw unbegunGeneration();
    // A turn that finished as the cancellation arrived posts its whole reply: the run did finish. #250: with what it
    // cites; a reply without citations, as every one before, posts with its text alone.
    const { sources } = generated;
    const posted = await settled(() =>
      sources === undefined ? postReply(request, generated.text) : postReply(request, generated.text, sources),
    );
    await scoreInShadow(request, settings, posted, sources ?? []);
    return posted;
  } catch (error) {
    if (!isCancellation(error) || !workflowCancelled()) throw error;
    // #37, item 2: the workflow is cancelled, so its steps from here run where the cancellation does not reach. The
    // run may still be queued, cancelled before it started working.
    await CancellationScope.nonCancellable(async () => {
      await markRunWorking(request);
      await endCancelledRun(request, partial);
    });
    // The workflow ends cancelled, as Temporal was asked.
    throw error;
  }
}

/**
 * The run starts working; false for a run a person removed from the queue (#387), which never works, when the workflow
 * is one that `stops`. A workflow from before fails, as it did, on a run that is not queued.
 */
async function startWorking(request: RunRequest, stops: boolean, locally = false): Promise<boolean> {
  try {
    // A stop wakes the wait once: the stop removed the run from the queue, which the next ask finds.
    let wokenByStop = false;
    for (;;) {
      const started = await (locally ? localStart.markRunWorking : markRunWorking)(request);
      // A run that never waited writes no marker: its history is the one it had before #1369.
      if (started?.waiting !== true || !patched(WORKSPACE_LIMIT_PATCH)) return true;
      // Still queued: it asks again after a while, or at once when a person stops it.
      await condition(() => stops && stopRequested && !wokenByStop, WORKSPACE_PLACE_CHECK);
      if (stops && stopRequested) wokenByStop = true;
    }
  } catch (error) {
    // Local activities return their ApplicationFailure directly; remote ones wrap it in ActivityFailure.
    const cause = error instanceof ActivityFailure ? error.cause : error;
    if (stops && cause instanceof ApplicationFailure && cause.type === RUN_REMOVED_FROM_QUEUE) return false;
    throw error;
  }
}

/**
 * #386 (E5): the approved write runs once, to its end even if the workflow is cancelled meanwhile, so the record of
 * what was done is exact. An execution Temporal gave up on, its worker gone, is never tried again: `interrupted`.
 */
async function act(
  request: RunRequest,
  settings: Awaited<ReturnType<typeof runSettings>>,
  approvalId: string,
  permissionsVersion: number,
): Promise<{ result: string }> {
  const executeAction = actionStep(settings);
  try {
    return await settled(() => executeAction(request, { approvalId, permissionsVersion }));
  } catch (error) {
    if (!(error instanceof ActivityFailure)) throw error;
    return await settled(() => interruptAction(request, approvalId));
  }
}

/** #302: only a reply posted whole, with what it was given to cite, is scored, when the Output Checker is on. */
async function scoreInShadow(
  request: RunRequest,
  settings: Awaited<ReturnType<typeof runSettings>>,
  posted: RunEnd,
  sources: readonly unknown[],
): Promise<void> {
  const scored = posted.outcome === "posted" && sources.length > 0;
  if (scored && settings.outputCheck !== undefined && patched(OUTPUT_CHECK_PATCH)) await checkInShadow(request);
}

/**
 * #302, ADR-0057: the Output Checker scores the reply already in the Room, in shadow: whatever it answers, and whether
 * it answers at all, the run stays as it ended. Its failures are recorded by its step; one that never got there is
 * only logged, with the run's id.
 */
async function checkInShadow(request: RunRequest): Promise<void> {
  try {
    await checkReply(request);
  } catch (error) {
    log.warn("output check step gave up", {
      runId: toPublicId("run", request.runId),
      cancelled: isCancellation(error),
    });
  }
}

/** The workflow itself was cancelled; a scope it opened may be cancelled while it is not. */
const workflowCancelled = () => CancellationScope.current().consideredCancelled;

/**
 * #37: a step that writes how the run ended runs to its end once the model's turn is over, even if the workflow is
 * cancelled meanwhile: the run never stays working because a cancellation arrived between the turn and the post.
 */
const settled = <T>(step: () => Promise<T>) => CancellationScope.nonCancellable(step);

/** #305: a run started before G0 never recorded a version, so its generation never meets a change of it. */
const unbegunGeneration = () =>
  ApplicationFailure.nonRetryable("A run started before #305 met a change of the Room's permissions");

/** The run's steps as #20 left them, for the runs started before #37 (`RUN_OUTCOMES_PATCH`). */
async function runBefore37(request: RunRequest): Promise<RunEnd> {
  const settings = await runSettings();
  const { generateReply } = modelTurn(settings);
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
  if (generated.kind === "permissions_changed") throw unbegunGeneration();
  return postReply(request, generated.text);
}

/**
 * Why the model's turn failed, from what Temporal reports once it stops retrying; undefined when the run is not to
 * end failed: the workflow itself was cancelled (#37), or the run is gone. A stream that stayed silent on the last
 * attempt timed out (#37).
 */
function failureOf(error: unknown): RunFailure | undefined {
  if (isCancellation(error)) {
    // Only the safety net's timer cancels the scope while the workflow is not cancelled.
    return workflowCancelled() ? undefined : "timeout";
  }
  if (!(error instanceof ActivityFailure)) return undefined;
  const cause = error.cause;
  // The activity's own time ran out on its last attempt, or its worker stopped answering on every one.
  if (cause instanceof TimeoutFailure) return "timeout";
  if (!(cause instanceof ApplicationFailure)) return "unexpected_error";
  if (cause.type === MODEL_REFUSED) return "model_refused";
  if (cause.type === MODEL_UNAVAILABLE) return "model_unavailable";
  if (cause.type === MODEL_STALLED) return "timeout";
  if (cause.type === "run_not_found") return undefined;
  return "unexpected_error";
}

/**
 * #1157: the closed reason a model's turn that failed before any answer of the provider carries in its failure's details
 * (a credential, its auth); undefined for any other failure. The activity that ends the run checks it against the list.
 */
function modelFailureReasonOf(error: unknown): string | undefined {
  if (!(error instanceof ActivityFailure) || !(error.cause instanceof ApplicationFailure)) return undefined;
  const [reason] = error.cause.details ?? [];
  return typeof reason === "string" ? reason : undefined;
}

/**
 * #37: the heartbeat Temporal kept of a model's turn whose worker stopped answering on its last attempt, for the run
 * to record what that attempt spent and the call it left open; undefined for any other failure, whose attempt wrote it.
 */
function lastHeartbeatOf(error: unknown): unknown {
  if (!(error instanceof ActivityFailure) || !(error.cause instanceof TimeoutFailure)) return undefined;
  return error.cause.lastHeartbeatDetails;
}
