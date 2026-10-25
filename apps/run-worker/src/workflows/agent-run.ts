import { RUN_FINISHED_SIGNAL, type RunRequest, roomScheduleWorkflowId, toPublicId } from "@agora/contracts";
import type { RunFailure } from "@agora/domain";
import {
  ActivityCancellationType,
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  CancelledFailure,
  getExternalWorkflowHandle,
  isCancellation,
  log,
  patched,
  proxyActivities,
  proxyLocalActivities,
  sleep,
  TimeoutFailure,
  workflowInfo,
} from "@temporalio/workflow";
import type { RunActivities, RunEnd } from "../activities/index.ts";
import { MODEL_REFUSED, MODEL_STALLED, MODEL_UNAVAILABLE } from "./model-failure.ts";
import { OUTPUT_CHECK_ATTEMPTS, OUTPUT_CHECK_TIMEOUT } from "./output-check.ts";

const { runSettings } = proxyLocalActivities<RunActivities>({ startToCloseTimeout: "10 seconds" });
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

const { checkReply } = proxyActivities<RunActivities>({
  startToCloseTimeout: OUTPUT_CHECK_TIMEOUT,
  retry: { maximumAttempts: OUTPUT_CHECK_ATTEMPTS },
});

/** #308: why the gate had a generation done again (the activities' `RedoReason`, which the workflow imports only as a type). */
type RedoReason = "permissions_changed" | "citation_outside_room";

/** The model's turn, as both versions of the run call it. */
function modelTurn(settings: Awaited<ReturnType<typeof runSettings>>) {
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
  return generateReply;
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
  try {
    return await runSteps(request);
  } finally {
    await tellSchedule(request);
  }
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
  const carriesVersion = patched(POST_VERSION_PATCH);
  // #37: the text of a turn the workflow's cancellation stopped, posted once the run is cancelled; #305: with the
  // version its generation began with.
  let partial = "";
  let partialVersion: number | undefined;
  try {
    const settings = await runSettings();
    const generateReply = modelTurn(settings);
    await markRunWorking(request);
    // #20, item 6: the safety net, over the whole run: the generations redone (#305) share its total time. Past it,
    // the scope is cancelled, and the call to the model with it.
    const net = new CancellationScope();
    const timer = new CancellationScope();
    void timer
      .run(() => sleep(settings.maxDurationMs))
      .then(
        () => net.cancel(),
        () => undefined,
      );
    try {
      // #308: why the gate refused the generation before, which the next one records as it begins.
      let refusedFor: RedoReason | undefined;
      for (let redoCount = 0; ; redoCount++) {
        let generated: Awaited<ReturnType<typeof generateReply>>;
        // #305, G5: the version this generation began with, posted with its reply.
        let generatedWith: number | undefined;
        const redo = refusedFor === undefined ? undefined : { count: redoCount, reason: refusedFor };
        try {
          generated = await net.run(async () => {
            // #305, G0: each generation begins with the Room's version of its permissions recorded on the run.
            const begun =
              redo !== undefined && patched(CITATION_GATE_PATCH)
                ? await beginRedoneGeneration(request, redo)
                : await beginGeneration(request);
            // Before the patch, G0 answered nothing.
            if (carriesVersion) generatedWith = begun.permissionsVersion;
            return generateReply(request, { keepPartial: true });
          });
        } catch (error) {
          const failure = failureOf(error);
          if (failure === undefined) throw error;
          return await settled(() => endRun(request, failure, lastHeartbeatOf(error)));
        }
        if (generated.kind === "cancelled") {
          // The safety net's timer stopped the turn while the workflow was not cancelled: the run ran out of time,
          // and what it wrote stays out of the Room, as for every failure (ADR-0036).
          if (!workflowCancelled()) return await settled(() => endRun(request, "timeout"));
          partial = generated.text;
          partialVersion = generatedWith;
          throw new CancelledFailure("The run was cancelled");
        }
        if (generated.kind === "ended") return await settled(() => endRun(request, generated.outcome));
        // #20: a run at one of its limits posts nothing; the Room sees it stopped.
        if (generated.kind === "limit_reached") return await settled(() => endRun(request, generated.limit));
        if (generated.kind === "permissions_changed") refusedFor = "permissions_changed";
        else {
          // #250: with what it cites; #305: through the gate, which may answer that the Room's permissions changed;
          // #308: or that the reply cites outside the Room's slices.
          const { text, sources = [] } = generated;
          const permissionsVersion = generatedWith;
          const posted = await settled(() =>
            permissionsVersion === undefined
              ? postGatedReply(request, text, sources, redoCount)
              : patched(CITATION_GATE_PATCH)
                ? postGatedReplyV3(request, { text, sources, permissionsVersion }, redoCount)
                : postGatedReplyV2(request, { text, sources, permissionsVersion }, redoCount),
          );
          if (!("redo" in posted)) {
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
    }
  } catch (error) {
    if (!isCancellation(error) || !workflowCancelled()) throw error;
    // #37, item 2: the workflow is cancelled, so its steps from here run where the cancellation does not reach. The
    // run may still be queued, cancelled before it started working.
    await CancellationScope.nonCancellable(async () => {
      await markRunWorking(request);
      await (partialVersion === undefined
        ? endCancelledRun(request, partial)
        : endCancelledRun(request, partial, partialVersion));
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
    const generateReply = modelTurn(settings);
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
      return await settled(() => endRun(request, failure, lastHeartbeatOf(error)));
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
  const generateReply = modelTurn(settings);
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
 * #37: the heartbeat Temporal kept of a model's turn whose worker stopped answering on its last attempt, for the run
 * to record what that attempt spent and the call it left open; undefined for any other failure, whose attempt wrote it.
 */
function lastHeartbeatOf(error: unknown): unknown {
  if (!(error instanceof ActivityFailure) || !(error.cause instanceof TimeoutFailure)) return undefined;
  return error.cause.lastHeartbeatDetails;
}
