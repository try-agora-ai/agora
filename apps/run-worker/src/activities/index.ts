import { type RunRequest, toPublicId } from "@agora/contracts";
import {
  type ActionResult,
  type AgentRuntime,
  AgentRuntimeError,
  type AgentTranscript,
  type AgoraHelpPages,
  type AuthContext,
  afterWork,
  approvalPathOf,
  beginGeneration,
  checkRunReply,
  type Decision,
  type Deps,
  endCancelledRun,
  endRunWithoutReply,
  endStoppedRun,
  executeAction,
  expireApproval,
  generateRunReply,
  interruptAction,
  isAgentRuntimeFailureReason,
  type OutputChecker,
  type PendingAction,
  pendingCallsOf,
  postRunReply,
  type ResumedReply,
  type RetrievedSource,
  type RunFailure,
  type RunLimit,
  type RunOutcome,
  type RunSpent,
  readPersonalRunReply,
  readRunStart,
  recordLostRunCalls,
  renewAgentWriting,
  reportFinishedRun,
  requestApproval,
  resumeAfterDecision,
  runSpentSoFar,
  settleEndedRun,
  startRunWorking,
  storePersonalRunReply,
  type ToolTokens,
} from "@agora/domain";
import {
  markGateDecision,
  markRunEnd,
  recordActionEnd,
  recordApprovalDecision,
  recordAttentionSent,
  recordFinishedRun,
  recordReplyCitations,
  recordRunPhase,
  recordRunStarted,
  recordToolWrite,
  recordUsageEvent,
  traceOutputCheck,
} from "@agora/telemetry";
import { ApplicationFailure, CancelledFailure, Context } from "@temporalio/activity";
import { defaultPayloadConverter } from "@temporalio/common";
import type { RunSettings } from "../config.ts";
import { MODEL_REFUSED, MODEL_STALLED, MODEL_UNAVAILABLE } from "../workflows/model-failure.ts";
import { OUTPUT_CHECK_ATTEMPTS, OUTPUT_CHECK_FAILED } from "../workflows/output-check.ts";
import { RUN_REMOVED_FROM_QUEUE } from "../workflows/run-stop.ts";
import { isRetrievedSources } from "./retrieved-sources.ts";

// Thin activities (skill `arquitetura`): each one calls a use case of @agora/domain and translates its outcome
// into what Temporal understands. The workflows only know their type.

/** Why a run ends without posting, decided before the model is called (#19). */
type EndedBeforeReply = "requester_lost_access" | "agent_not_in_room";

/** The usage of the model's turn, summed over its calls (#18, item 12). */
type KnownUsage = {
  known: true;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
};

/**
 * What the run spent in all, in whole millionths of a dollar (ADR-0036), and whether every call to the model told
 * its cost (#37): a call cut short, or one whose worker died, was paid and reported nothing.
 */
type RunCost = { microUsd: number; complete: boolean };

/**
 * What the model's turn delivers to the step that posts it (#18, item 7): the reply's text and the usage, plain
 * values; that the run reached one of its limits, with nothing to post (#20); that the run ends without a reply; or,
 * when the workflow asked for it, that the run was cancelled, with the text written by then and its usage unknown,
 * never zero (#37). #250: a reply that cites carries the chunks it marks, under their refs: the workflow holds them
 * with the text until the post.
 */
type GeneratedReply = (
  | { kind: "reply"; text: string; usage: KnownUsage; cost: RunCost; sources?: RetrievedSource[] }
  | { kind: "limit_reached"; limit: RunLimit }
  | { kind: "ended"; outcome: EndedBeforeReply }
  | { kind: "cancelled"; text: string; usage: { known: false }; cost: RunCost }
  /** #305: the Room's permissions changed before a call to a tool: nothing to post, the reply is generated again. */
  | { kind: "permissions_changed" }
) & { replyId?: string };

/**
 * #386: what the model's turn of a run that pauses on writes delivers (`generateReplyV2`): as `GeneratedReply`, or that
 * the reply paused on the write `action`, with what it goes on from once the Room decides it. The workflow holds the
 * transcript in its history until then, as it holds a reply until the post (ADR-0035, ADR-0069).
 */
type GeneratedReplyV2 =
  | GeneratedReply
  | {
      kind: "approval_needed";
      transcript: AgentTranscript;
      action: PendingAction;
      sources: RetrievedSource[];
      cost: RunCost;
    };

/** #386: the run's request is in the Room, the run waits for it; or the gate refused it and the run generates again. */
type Requested = { approvalId: string } | Redo | RunEnd;

/**
 * What the model's turn keeps in its heartbeat for the next attempt: what the run spent (ADR-0036), how many calls to
 * the model told no usage, and whether a call was open, so the next attempt counts the one a dead worker left (#37).
 *
 * #1321 (ADR-0148): and which attempt it is, the calls it made and the input the next one sends, so whoever reads the
 * heartbeat of a dead worker records the usage event of the call it left open. A heartbeat from before has no attempt.
 */
type Heartbeat = RunSpent & {
  unknownUsageCalls: number;
  callOpen: boolean;
  attempt?: string | undefined;
  calls: number;
  nextInputTokens: number;
  requestOpen: boolean;
  pending: ReturnType<typeof pendingCallsOf>;
};

/**
 * How a run ended (#19, #20): its reply posted, why it did not enter the Room, the limit it stopped at or why it
 * failed. Never the reply itself.
 */
export type RunEnd = { outcome: RunOutcome };

/** #305: the gate refused the post because the Room's permissions changed; the run is still working, nothing posted. */
type Redo = { redo: "permissions_changed" };

/** #308: why the gate refused the post: the Room's permissions changed, or the reply cites outside the Room's slices. */
type RedoReason = "permissions_changed" | "citation_outside_room";

/** #308: the gate refused the post, and why; the run is still working, nothing posted. */
type RedoWithReason = { redo: RedoReason };

export type ActivityDeps = Pick<
  Deps,
  | "db"
  | "redis"
  | "clock"
  | "logger"
  | "libraryIndex"
  | "toolServer"
  | "messageAttachments"
  | "runLauncher"
  | "calls"
  | "turnJudge"
  | "billing"
> & {
  agentRuntime: AgentRuntime;
  memoryMaintenanceModel?: string;
  agoraHelp?: AgoraHelpPages;
  /** #384: the vault, where an operation of a Tool reads its token (ADR-0063). */
  toolTokens: ToolTokens;
  /** #302: the Output Checker, when OUTPUT_CHECKER_MODEL is set; without it no reply is scored. */
  outputChecker?: OutputChecker;
  /** ADR-0124: browser notifications, when the VAPID keys are set. */
  webPush?: Deps["webPush"];
};

/** The run acts for the person who asked for it, in their workspace (ADR-0009). */
const authOf = (request: RunRequest): AuthContext => ({
  userId: request.requestedBy,
  workspaceId: request.workspaceId,
  role: request.role,
});

/** The run's writing signal (#19, item 2), by the ids the request carries. */
const writingOf = (request: RunRequest) => ({ roomId: request.roomId, agentId: request.agentId, runId: request.runId });

/** #388: how a run ends with nothing in the Room for who asked: no line, so no notice. */
const ENDS_WITHOUT_NOTICE: ReadonlySet<RunOutcome> = new Set<RunOutcome>([
  "requester_lost_access",
  "agent_not_in_room",
  "held",
  "nothing_posted",
]);

/**
 * #388 (P12): the reply of a run, or the line of its failure or limit, told who asked for it, by the use case that
 * wrote it; counted once, by the call that ended the run. One to a person suspended meanwhile is counted, not sent.
 */
function countRunEndNotice(ended: { outcome: RunOutcome; resent: boolean }): void {
  if (!ended.resent && !ENDS_WITHOUT_NOTICE.has(ended.outcome)) recordAttentionSent("run_end", 1);
}

/**
 * #305, G5: every version of the post through the gate; `reportEnd` reports the run that ended. #308: a refusal says
 * why, G5's change of permissions or G4's citation outside the Room.
 */
async function postThroughGate(
  deps: ActivityDeps,
  reportEnd: (request: RunRequest) => Promise<void>,
  request: RunRequest,
  reply: { text: string; sources: RetrievedSource[]; permissionsVersion?: number; replyId?: string },
  redoCount: number,
): Promise<RunEnd | RedoWithReason> {
  const posted = await postRunReply(deps, authOf(request), { runId: request.runId, ...reply });
  if (!posted.ok) {
    const { code } = posted.error;
    if (code === "permissions_changed" || code === "citation_outside_room") {
      markGateDecision({ decision: "redone", redoCount, reason: code });
      return { redo: code };
    }
    throw ApplicationFailure.nonRetryable("The run's reply could not be posted", code);
  }
  if (posted.value.outcome === "posted" && !posted.value.resent) markGateDecision({ decision: "released", redoCount });
  if (posted.value.citations) recordReplyCitations(posted.value.citations);
  countRunEndNotice(posted.value);
  await reportEnd(request);
  return { outcome: posted.value.outcome };
}

/**
 * #308: the answer of a post as a workflow from before `CITATION_GATE_PATCH` reads it, which knows only one reason to
 * redo: G4's refusal is a redo for it too, and a run of it that runs out of redos ends `permissions_changed`.
 */
const asBefore308 = (posted: RunEnd | RedoWithReason): RunEnd | Redo =>
  "redo" in posted ? { redo: "permissions_changed" } : posted;

/** #308: why the gate held the reply of a run that ended with `outcome`, when it ran out of redos. */
function heldByOf(outcome: RunOutcome): RedoReason | undefined {
  if (outcome === "permissions_changed") return "permissions_changed";
  if (outcome === "held_by_gate") return "citation_outside_room";
  return undefined;
}

/**
 * #22: the run just ended: its metrics, and the alert of its workspace's daily cost. #233: and how it ended, on the
 * span of this step.
 */
const reportEndOf =
  (deps: ActivityDeps, settings: RunSettings) =>
  async (request: RunRequest): Promise<void> => {
    // ADR-0151: the reservation goes back and a provider's failure is refunded before the metrics; once, if repeated.
    await settleEndedRun(deps, authOf(request), { runId: request.runId });
    const report = await reportFinishedRun(deps, authOf(request), {
      runId: request.runId,
      dailyCostAlertMicroUsd: settings.dailyCostAlertMicroUsd,
    });
    if (!report) return;
    recordFinishedRun(report);
    markRunEnd(report);
  };

export function createActivities(deps: ActivityDeps, settings: RunSettings) {
  /**
   * #22: the run just ended: its metrics, and the alert of its workspace's daily cost. #233: and how it ended, on the
   * span of this step.
   */
  const reportEnd = reportEndOf(deps, settings);

  return {
    /** The worker's settings for a run, recorded in the history by a local activity: the workflow reads no config. */
    async runSettings(): Promise<RunSettings> {
      return { ...settings };
    },

    /**
     * #305, G0: a generation of the reply begins with the version of the Room's permissions recorded on the run, read
     * from the Postgres. A Postgres that does not answer fails the activity, retried by Temporal: no generation begins
     * without it. The version goes back to the workflow, which carries it with the generation's reply to the post.
     */
    async beginGeneration(request: RunRequest): Promise<{ permissionsVersion: number }> {
      const begun = await beginGeneration(deps, authOf(request), { runId: request.runId });
      if (!begun.ok) throw ApplicationFailure.nonRetryable("The run's generation could not begin", begun.error.code);
      return begun.value;
    },

    /**
     * #308: G0 of a generation the gate had redone: `redo` is which redo it is, from 1, and why the gate refused the
     * one before, recorded in the log of audit as `gate.redone`, once, before the version is read. A workflow from
     * before `CITATION_GATE_PATCH` begins every generation with `beginGeneration`, and records no redo.
     */
    async beginRedoneGeneration(
      request: RunRequest,
      redo: { count: number; reason: RedoReason },
    ): Promise<{ permissionsVersion: number }> {
      const begun = await beginGeneration(deps, authOf(request), { runId: request.runId, redo });
      if (!begun.ok) throw ApplicationFailure.nonRetryable("The run's generation could not begin", begun.error.code);
      return begun.value;
    },

    /**
     * #305, G5: the post of a run whose generations began with G0. The gate compares the versions under the Room's
     * lock: the same, the reply enters as in `postReply`; another, nothing is written and the workflow generates it
     * again. `redoCount`, the redos made before this post, goes on the post's span with the decision.
     *
     * `reply.permissionsVersion` is the one its own generation's G0 answered, never the run's: a redone generation
     * moves the run's, and an attempt of this post Temporal already gave up on, finishing late, would match it.
     */
    async postGatedReplyV2(
      request: RunRequest,
      reply: { text: string; sources: RetrievedSource[]; permissionsVersion: number; replyId?: string },
      redoCount: number,
    ): Promise<RunEnd | Redo> {
      return asBefore308(await postThroughGate(deps, reportEnd, request, reply, redoCount));
    },

    /**
     * #308: the post through the gate of a workflow from `CITATION_GATE_PATCH` on, as `postGatedReplyV2`, with G4 too:
     * a refusal says why, so the run that runs out of redos ends with its reason (`permissions_changed` or
     * `held_by_gate`). A new name, not a new answer of `postGatedReplyV2`: a workflow from before reads only
     * `permissions_changed` from that one.
     */
    async postGatedReplyV3(
      request: RunRequest,
      reply: { text: string; sources: RetrievedSource[]; permissionsVersion: number; replyId?: string },
      redoCount: number,
    ): Promise<RunEnd | RedoWithReason> {
      const text =
        reply.replyId === undefined
          ? reply.text
          : await readPersonalRunReply(deps, authOf(request), { runId: request.runId, replyId: reply.replyId });
      return await postThroughGate(deps, reportEnd, request, { ...reply, text }, redoCount);
    },

    /**
     * #305: the post as a workflow from before `POST_VERSION_PATCH` schedules it, with no version: the run's is taken,
     * as it was. An activity scheduled before the deploy reaches this worker with these arguments. It goes with the
     * runs started before that deploy, once none of them is open.
     */
    async postGatedReply(
      request: RunRequest,
      text: string,
      sources: RetrievedSource[],
      redoCount: number,
    ): Promise<RunEnd | Redo> {
      return asBefore308(await postThroughGate(deps, reportEnd, request, { text, sources }, redoCount));
    },

    /**
     * The run works, and the Room sees its agent writing. #387: a run a person removed from the queue never works, and
     * fails this step with `RUN_REMOVED_FROM_QUEUE`, which a workflow from `STOP_PATCH` on reads as its end. #1369
     * (ADR-0164): with as many Runs of the workspace working as its limit allows, the run stays queued and the step
     * answers `waiting`; the workflow asks again later. A run that became working answers nothing, as before.
     */
    async markRunWorking(request: RunRequest): Promise<{ waiting: true } | undefined> {
      const moved = await startRunWorking(deps, authOf(request), { runId: request.runId });
      // Neither comes right on another try: the run is gone from the workspace, or a step ran out of order.
      if (!moved.ok) throw ApplicationFailure.nonRetryable("The run could not become working", moved.error.code);
      if (moved.value.removed) {
        throw ApplicationFailure.nonRetryable("The run was removed from the queue", RUN_REMOVED_FROM_QUEUE);
      }
      if (moved.value.waiting) return { waiting: true };
      // #383: its wait in the Room's schedule, counted once, when it first became working.
      if (moved.value.resent) return undefined;
      const start = await readRunStart(deps, authOf(request), request.runId);
      if (start) recordRunStarted(start);
      return undefined;
    },

    /**
     * #19, items 3 to 5: the reply enters the Room once, through `checkBeforePost`, and only then is the run done. A
     * retry finds the message it already wrote. #250: with the citations of the `sources` its text marks.
     */
    async postReply(request: RunRequest, text: string, sources?: RetrievedSource[]): Promise<RunEnd> {
      const posted = await postRunReply(deps, authOf(request), {
        runId: request.runId,
        text,
        ...(sources !== undefined && { sources }),
      });
      if (!posted.ok) throw ApplicationFailure.nonRetryable("The run's reply could not be posted", posted.error.code);
      if (posted.value.citations) recordReplyCitations(posted.value.citations);
      countRunEndNotice(posted.value);
      await reportEnd(request);
      return { outcome: posted.value.outcome };
    },

    /**
     * #302, ADR-0057: the Output Checker scores the reply the run posted, in shadow, and records its verdict in the log
     * of audit. It gets ids only: the reply and its sources are read from the input of the run's post, in the
     * workflow's history, so they enter the history once. A failure on the first attempt is retried; on the last it
     * is recorded, and the workflow goes on as if nothing happened.
     */
    async checkReply(request: RunRequest): Promise<void> {
      const { outputChecker } = deps;
      const { outputCheck } = settings;
      if (outputChecker === undefined || outputCheck === undefined) {
        throw ApplicationFailure.nonRetryable("The Output Checker is off", "OutputCheckerOff");
      }
      const context = Context.current();
      const posted = await postedReplyOf(context);
      const checked = await traceOutputCheck(async () => {
        const result = await checkRunReply({ ...deps, outputChecker }, authOf(request), {
          runId: request.runId,
          ...posted,
          timeoutMs: outputCheck.timeoutMs,
          lastAttempt: context.info.attempt >= OUTPUT_CHECK_ATTEMPTS,
          // #1338: the check's attempt keys its usage event.
          attempt: attemptOf(context),
        });
        if (!result.ok) throw ApplicationFailure.nonRetryable("The run was not found", result.error.code);
        return result.value;
      });
      if (checked.type === "output_check.failed" && !checked.recorded) {
        throw ApplicationFailure.retryable("The Output Checker gave no verdict", OUTPUT_CHECK_FAILED);
      }
    },

    /**
     * #37: the run's workflow was cancelled while it worked. What the agent had written enters the Room with the
     * notice, or, with nothing written, the run ends with nothing posted; either way it ends cancelled.
     *
     * #305, G5: `permissionsVersion` is the one the generation that wrote `text` began with, never the run's, which an
     * attempt of G0 Temporal gave up on may still move. A workflow from before `POST_VERSION_PATCH` passes none, and
     * the run's is taken, as it was.
     */
    async endCancelledRun(
      request: RunRequest,
      text: string,
      permissionsVersion?: number,
      replyId?: string,
    ): Promise<RunEnd> {
      const body =
        replyId === undefined
          ? text
          : await readPersonalRunReply(deps, authOf(request), { runId: request.runId, replyId });
      const ended = await endCancelledRun(deps, authOf(request), {
        runId: request.runId,
        text: body,
        ...(permissionsVersion !== undefined && { permissionsVersion }),
      });
      if (!ended.ok) throw ApplicationFailure.nonRetryable("The cancelled run could not end", ended.error.code);
      countRunEndNotice(ended.value);
      await reportEnd(request);
      return { outcome: ended.value.outcome };
    },

    /**
     * The run ends without posting, and records why (#19): or it stopped at a limit, or it failed (#20).
     *
     * #37: `lastHeartbeat` is the one Temporal kept of a model's turn whose worker stopped answering on its last
     * attempt: what that attempt spent, and the call it left open, are recorded here, as no attempt after it will.
     *
     * #1157: `modelFailureReason`, the closed reason of a model's turn that failed before any answer of the provider,
     * as the workflow read it from the failure; a value outside the runtime's list is dropped.
     */
    async endRun(
      request: RunRequest,
      outcome: EndedBeforeReply | RunLimit | RunFailure,
      lastHeartbeat?: unknown,
      modelFailureReason?: string,
    ): Promise<RunEnd> {
      const heartbeat = lastHeartbeat === undefined ? undefined : heartbeatOf(lastHeartbeat);
      const spent = heartbeat && leftBy(heartbeat);
      if (heartbeat) await recordLostCalls(deps, settings, request, heartbeat);
      const ended = await endRunWithoutReply(deps, authOf(request), {
        runId: request.runId,
        outcome,
        spent,
        modelFailureReason: isAgentRuntimeFailureReason(modelFailureReason) ? modelFailureReason : undefined,
      });
      if (!ended.ok) throw ApplicationFailure.nonRetryable("The run could not end", ended.error.code);
      // #308: the run ran out of redos, and the gate held its reply for the last refusal's reason.
      const heldBy = heldByOf(ended.value.outcome);
      if (heldBy !== undefined && !ended.value.resent) {
        markGateDecision({ decision: "held", redoCount: settings.permissionsMaxRedos, reason: heldBy });
      }
      countRunEndNotice(ended.value);
      await reportEnd(request);
      return { outcome: ended.value.outcome };
    },

    /**
     * The model's turn (#18, items 9 to 12). It has no effect outside: it only returns, and a retry generates again.
     * The heartbeat goes by the clock, not by token, because Temporal hands a cancellation to an activity only in
     * the answer to one; the cancellation reaches the model through the signal.
     *
     * #20: what the run spent travels in the heartbeat's details, which Temporal keeps and hands to the next attempt,
     * also when this worker dies; each attempt starts from it, so a retry or a restart never resets the run's limits.
     *
     * #37: a stream silent for longer than `streamIdleTimeoutMs` is aborted and the attempt retried. Cancelled by its
     * workflow (`cancelRequested`), and only when the workflow says it keeps the partial text (`keepPartial`, which a
     * workflow started before #37 does not), the turn returns the text written so far instead of throwing; a worker
     * shutting down (`workerShutdown`) still throws, so another worker generates the reply again.
     */
    async generateReply(request: RunRequest, options = { keepPartial: false }): Promise<GeneratedReply> {
      const generated = await modelTurn(deps, settings, request, options, false);
      // Without `pauseOnWrites` a write only answers that it needs an approval (#384).
      if (generated.kind === "approval_needed") throw new Error("A turn that does not pause on writes paused");
      return generated;
    },

    /**
     * #386: the model's turn of a workflow from `APPROVAL_PATCH` on, as `generateReply`: a write the model asks for
     * pauses the reply (`approval_needed`), and `options.resume` goes on from a paused one. A new name, not a new
     * answer of `generateReply`: a workflow from before cannot wait for an approval.
     */
    async generateReplyV2(
      request: RunRequest,
      options: { keepPartial: boolean; resume?: ResumedReply | undefined },
    ): Promise<GeneratedReplyV2> {
      return await modelTurn(deps, settings, request, options, true);
    },

    /** ADR-0072: a new signature/name keeps activities already scheduled with V2 replayable. */
    async generateReplyV3(
      request: RunRequest,
      options: { keepPartial: boolean; resume?: ResumedReply | undefined; firstTaskAt: number },
    ): Promise<GeneratedReplyV2 & { lastTokenAt?: number }> {
      let called = false;
      let lastTokenAt: number | undefined;
      const agentRuntime: AgentRuntime = {
        readsImages: (model) => deps.agentRuntime.readsImages(model),
        contextWindow: (model) => deps.agentRuntime.contextWindow(model),
        reply: (input) =>
          deps.agentRuntime.reply({
            ...input,
            onModelTiming: (event) => {
              const now = performance.timeOrigin + performance.now();
              if (event === "request" && !called) {
                called = true;
                recordRunPhase("run.task_to_model", toPublicId("run", request.runId), options.firstTaskAt, now);
              }
              if (event === "token") lastTokenAt = now;
              input.onModelTiming?.(event);
            },
          }),
      };
      const generated = await modelTurn({ ...deps, agentRuntime }, settings, request, options, true);
      if (generated.kind === "reply" || generated.kind === "cancelled") {
        const replyId = await storePersonalRunReply(deps, authOf(request), {
          runId: request.runId,
          text: generated.text,
        });
        if (replyId !== undefined)
          return { ...generated, text: "", replyId, ...(lastTokenAt !== undefined && { lastTokenAt }) };
      }
      return { ...generated, ...(lastTokenAt !== undefined && { lastTokenAt }) };
    },
  };
}

/**
 * #302: the reply the run posted and the sources it cited from, as the workflow handed them to the post: its history is
 * where the run keeps them (ADR-0035), and the Output Checker's step gets ids only. #305: the post goes through the
 * gate, and a redone run scheduled one per generation; only the last entered the Room.
 */
async function postedReplyOf(context: Context): Promise<{ text: string; sources: RetrievedSource[] }> {
  const execution = context.info.workflowExecution;
  if (execution === undefined) throw new Error("The Output Checker's step ran outside a workflow");
  const history = await context.client.workflow.getHandle(execution.workflowId, execution.runId).fetchHistory();
  let posted: { text: string; sources: RetrievedSource[] } | undefined;
  for (const event of history.events ?? []) {
    const scheduled = event.activityTaskScheduledEventAttributes;
    const name = scheduled?.activityType?.name;
    if (
      name !== "postReply" &&
      name !== "postGatedReply" &&
      name !== "postGatedReplyV2" &&
      name !== "postGatedReplyV3"
    ) {
      continue;
    }
    const input = (scheduled?.input?.payloads ?? []).map((payload) => defaultPayloadConverter.fromPayload(payload));
    // The workflow wrote them, with the types of each post: `postGatedReplyV2` and `V3` take them in one object.
    const [text, sources] =
      name === "postGatedReplyV2" || name === "postGatedReplyV3" ? replyFields(input[1]) : [input[1], input[2]];
    if (typeof text === "string" && isRetrievedSources(sources)) posted = { text, sources };
  }
  if (posted === undefined) {
    throw ApplicationFailure.nonRetryable("The run's history has no reply posted with sources", "ReplyNotFound");
  }
  return posted;
}

const replyFields = (reply: unknown): [unknown, unknown] =>
  typeof reply === "object" && reply !== null && "text" in reply && "sources" in reply
    ? [reply.text, reply.sources]
    : [undefined, undefined];

/** What the model's turn returns for what the domain generated, built small and plain (#18, item 12). */
function replyOf(generated: Awaited<ReturnType<typeof generateRunReply>>, cost: RunCost): GeneratedReplyV2 {
  if (!generated.ok) {
    if (generated.error.code === "run_not_found") {
      throw ApplicationFailure.nonRetryable("The run was not found", generated.error.code);
    }
    return { kind: "ended", outcome: generated.error.code };
  }
  const reply = generated.value;
  if (reply.kind === "limit_reached") return { kind: "limit_reached", limit: reply.limit };
  if (reply.kind === "permissions_changed") return { kind: "permissions_changed" };
  if (reply.kind === "approval_needed") {
    const { transcript, action, sources } = reply;
    return { kind: "approval_needed", transcript, action, sources, cost };
  }
  // Only the signal aborts a reply, and an attempt stopped by it returned before.
  if (reply.kind === "aborted") throw new Error("A reply was aborted with no cancellation and no silent stream");
  const { usage } = reply;
  return {
    kind: "reply",
    text: reply.text,
    ...(reply.sources !== undefined && { sources: reply.sources }),
    usage: {
      known: true,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      totalTokens: usage.totalTokens,
      costUsd: usage.costUsd,
    },
    cost,
  };
}

/**
 * What the attempts before this one spent, from the last heartbeat Temporal kept; nothing on the first attempt. A
 * heartbeat from before #37 has no count of unknown usage and no open call.
 */
function heartbeatOf(details: unknown): Heartbeat {
  const field = (name: string): unknown =>
    typeof details === "object" && details !== null ? Reflect.get(details, name) : undefined;
  const value = (name: string): number => {
    const number = field(name);
    return typeof number === "number" && Number.isFinite(number) && number >= 0 ? number : 0;
  };
  const attempt = field("attempt");
  return {
    steps: value("steps"),
    activeMs: value("activeMs"),
    costMicroUsd: value("costMicroUsd"),
    unknownUsageCalls: value("unknownUsageCalls"),
    callOpen: field("callOpen") === true,
    attempt: typeof attempt === "string" && attempt !== "" ? attempt : undefined,
    calls: value("calls"),
    nextInputTokens: value("nextInputTokens"),
    requestOpen: field("requestOpen") === true,
    pending: pendingCallsOf(field("pending")),
  };
}

/**
 * #1321 (ADR-0148): the usage events the attempt that kept `heartbeat` could not record: the writes it did not see
 * committed, and, when its worker died with the turn open, the request it left in flight. Recorded once, whether the
 * next attempt or the Run's end reads it first.
 */
async function recordLostCalls(
  deps: ActivityDeps,
  settings: RunSettings,
  request: RunRequest,
  heartbeat: Heartbeat,
): Promise<void> {
  if (heartbeat.attempt === undefined) return;
  if (!heartbeat.callOpen && heartbeat.pending.length === 0) return;
  const recorded = await recordLostRunCalls(deps, authOf(request), {
    runId: request.runId,
    attempt: heartbeat.attempt,
    calls: heartbeat.calls,
    nextInputTokens: heartbeat.nextInputTokens,
    requestOpen: heartbeat.requestOpen,
    pending: heartbeat.pending,
    // `stopped()` closes the turn in the last heartbeat of an attempt that ended; still open, its worker died.
    workerDied: heartbeat.callOpen,
    multiplier: settings.billingMultiplier,
  });
  for (let each = 0; each < recorded.known; each++) recordUsageEvent("run", true);
  for (let each = 0; each < recorded.unknown; each++) recordUsageEvent("run", false);
}

/**
 * #1321 (ADR-0148): the attempt of the model's turn, unique within the Run: Temporal's execution of the workflow, the
 * activity in it and its attempt. A replay runs no activity, and each new attempt is a new name.
 */
const attemptOf = (context: Context): string => {
  const { workflowExecution, activityId, attempt } = context.info;
  // The model's turn always runs in a Run's workflow; Temporal types the execution as optional for standalone activities.
  if (workflowExecution === undefined) throw new Error("The model's turn ran outside a workflow");
  return `${workflowExecution.runId}:${activityId}:${attempt}`;
};

/**
 * What the attempts up to the one that kept `heartbeat` spent. A call left open there was paid for, and its usage never
 * arrived; the time before a call counts as one too, as a worker may die before or after it starts: the cost errs as
 * unknown, never as complete.
 */
function leftBy(heartbeat: Heartbeat): { spent: RunSpent; unknownUsageCalls: number } {
  const { steps, activeMs, costMicroUsd } = heartbeat;
  return {
    spent: { steps, activeMs, costMicroUsd },
    unknownUsageCalls: heartbeat.unknownUsageCalls + (heartbeat.callOpen ? 1 : 0),
  };
}

/** Each of what the run spent, the greater of the two. */
function atLeast(
  a: { spent: RunSpent; unknownUsageCalls: number },
  b: { spent: RunSpent; unknownUsageCalls: number },
): { spent: RunSpent; unknownUsageCalls: number } {
  return {
    spent: {
      steps: Math.max(a.spent.steps, b.spent.steps),
      activeMs: Math.max(a.spent.activeMs, b.spent.activeMs),
      costMicroUsd: Math.max(a.spent.costMicroUsd, b.spent.costMicroUsd),
    },
    unknownUsageCalls: Math.max(a.unknownUsageCalls, b.unknownUsageCalls),
  };
}

/**
 * Both reasons end the attempt as cancelled: asked for (`cancelRequested`), the run stops; the worker shutting down
 * (`workerShutdown`), Temporal retries it on another worker.
 */
function cancelled(context: Context): CancelledFailure {
  const reason = context.cancellationDetails?.workerShutdown ? "the worker is shutting down" : "it was cancelled";
  return new CancelledFailure(`The model's turn stopped: ${reason}`);
}

/**
 * The model's turn (#18, items 9 to 12), as `generateReply` and `generateReplyV2` take it: #386, `pauseOnWrites` pauses
 * the reply on a write the model asks for.
 */
async function modelTurn(
  deps: ActivityDeps,
  settings: RunSettings,
  request: RunRequest,
  options: { keepPartial: boolean; resume?: ResumedReply | undefined },
  pauseOnWrites: boolean,
): Promise<GeneratedReplyV2> {
  const context = Context.current();
  const before = heartbeatOf(context.info.heartbeatDetails);
  const fields = { runId: `run_${request.runId}`, attempt: context.info.attempt };
  // The source of the counter of attempts after the first of the model's turn (#37, observability).
  if (context.info.attempt > 1) deps.logger.info("run model call retried", fields);
  // #305: a redone generation is a new turn, with no heartbeat: it starts from what the run recorded, so the redos
  // share the run's limits. The greater of the two, as the record of an attempt may lag behind its heartbeat.
  let { spent, unknownUsageCalls } = atLeast(leftBy(before), await runSpentSoFar(deps, authOf(request), request));
  await recordLostCalls(deps, settings, request, before);
  let spentAt = deps.clock.now().getTime();
  let callOpen = false;
  const attempt = attemptOf(context);
  let attemptCalls: Pick<Heartbeat, "calls" | "nextInputTokens" | "requestOpen" | "pending"> = {
    calls: 0,
    nextInputTokens: 0,
    requestOpen: false,
    pending: [],
  };
  const details = (now: RunSpent): Heartbeat => ({ ...now, unknownUsageCalls, callOpen, attempt, ...attemptCalls });
  // A call to the model can outlast many beats without telling `onSpent`: each beat adds the time worked since
  // the last `spent`, so a worker that dies in the middle of the call does not give it back (ADR-0036).
  const spentNow = () => afterWork(spent, deps.clock.now().getTime() - spentAt);
  // The same clock keeps the Room's line of the agent writing alive (#19, item 2): a worker that dies stops both.
  const beat = setInterval(() => {
    context.heartbeat(details(spentNow()));
    void renewAgentWriting(deps, writingOf(request));
  }, settings.heartbeatIntervalMs);
  // #37, item 4: the call stops when the workflow cancels the turn, or when the stream hangs.
  const silence = new AbortController();
  const signal = AbortSignal.any([context.cancellationSignal, silence.signal]);
  let stalled = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const quiet = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      stalled = true;
      silence.abort();
    }, settings.streamIdleTimeoutMs);
  };
  /** The attempt ends here: the heartbeat the next attempt reads first, then the reason it stopped, if it did. */
  const stopped = (): ApplicationFailure | CancelledFailure | undefined => {
    callOpen = false;
    context.heartbeat(details(spent));
    if (context.cancellationSignal.aborted) return cancelled(context);
    if (!stalled) return undefined;
    // The source of the counter of calls aborted by a silent stream (#37, observability).
    deps.logger.warn("run model stream stalled", { ...fields, idleMs: settings.streamIdleTimeoutMs });
    return ApplicationFailure.retryable("The model's stream stopped sending", MODEL_STALLED);
  };
  try {
    callOpen = true;
    quiet();
    const generated = await generateRunReply(deps, authOf(request), {
      runId: request.runId,
      contextTokens: settings.contextTokens,
      mostContextTokens: settings.mostContextTokens,
      maxOutputTokens: settings.maxOutputTokens,
      searchTopK: settings.searchTopK,
      runWait: settings.runWait,
      signal,
      limits: settings.limits,
      spent,
      unknownUsageCalls,
      onProgress: quiet,
      pauseOnWrites,
      resume: options.resume,
      usageEvents: {
        attempt,
        multiplier: settings.billingMultiplier,
        onCalls: (state) => {
          const opened = state.requestOpen && !attemptCalls.requestOpen;
          attemptCalls = state;
          // #1321: a request starting is told to the server at once, not at the next beat: a worker killed in between
          // would leave a call the provider received with nothing saying it was in flight.
          if (opened) context.heartbeat(details(spentNow()));
        },
        onRecorded: (usageKnown) => recordUsageEvent("run", usageKnown),
      },
      onSpent: (next) => {
        spent = next;
        spentAt = deps.clock.now().getTime();
        context.heartbeat(details(spent));
      },
    });
    if (generated.ok && generated.value.kind === "aborted") {
      unknownUsageCalls++;
      // The source of the counter of calls whose usage is unknown (#37, observability).
      deps.logger.info("run model usage unknown", fields);
    }
    const why = stopped();
    const cost = { microUsd: spent.costMicroUsd, complete: unknownUsageCalls === 0 };
    if (why instanceof CancelledFailure) {
      const asked = !context.cancellationDetails?.workerShutdown;
      if (!asked || !options.keepPartial) throw why;
      // A turn that finished as the cancellation arrived is a whole reply: the workflow decides what it gets.
      if (!generated.ok || generated.value.kind !== "aborted") return replyOf(generated, cost);
      return { kind: "cancelled", text: generated.value.text, usage: { known: false }, cost };
    }
    if (why) throw why;
    return replyOf(generated, cost);
  } catch (error) {
    // The outcome of a cancellation is told by Temporal's reason, not by what the model said (spike #7).
    if (error instanceof ApplicationFailure || error instanceof CancelledFailure) throw error;
    const why = stopped();
    if (why) throw why;
    if (!(error instanceof AgentRuntimeError)) throw error;
    deps.logger.warn("run model call failed", {
      ...fields,
      status: error.status,
      retryable: error.retryable,
      reason: error.reason,
    });
    // A refusal of the provider (400, 401, 404…) is not retried; a failure for now (429, 5xx, network) is, up to
    // the maximum of attempts.
    // #1157: the closed reason of a failure before any answer of the provider travels in the failure's details, for
    // the workflow to hand to `endRun`; never the provider's words (ADR-0014).
    const details = error.reason === undefined ? [] : [error.reason];
    throw error.retryable
      ? ApplicationFailure.retryable(error.message, MODEL_UNAVAILABLE, ...details)
      : ApplicationFailure.nonRetryable(
          error.message,
          error.unavailable ? MODEL_UNAVAILABLE : MODEL_REFUSED,
          ...details,
        );
  } finally {
    clearInterval(beat);
    clearTimeout(idle);
  }
}

/**
 * #386: the activities of a run's wait for an approval and of its action (ADR-0069), registered with the others by the
 * worker; #387, and the end of a run a person stopped. Apart from `createActivities`, whose tests about other steps
 * register only those.
 */
export function createApprovalActivities(deps: ActivityDeps, settings: RunSettings) {
  const reportEnd = reportEndOf(deps, settings);
  return {
    /**
     * #386 (E5, E11): the run asks the Room to approve `action`, through the gate: `permissionsVersion` is the one the
     * generation that asked began with. `park` is the run's wait, from 1, so a retry finds the request it wrote.
     */
    async requestApproval(
      request: RunRequest,
      input: { park: number; permissionsVersion: number; action: PendingAction },
    ): Promise<Requested> {
      const requested = await requestApproval(deps, authOf(request), {
        runId: request.runId,
        ...input,
        ttlMs: settings.approvalTtlMs,
      });
      if (!requested.ok) {
        if (requested.error.code === "permissions_changed") {
          markGateDecision({ decision: "redone", redoCount: 0, reason: "permissions_changed" });
          return { redo: "permissions_changed" };
        }
        throw ApplicationFailure.nonRetryable("The run's approval could not be asked", requested.error.code);
      }
      if (requested.value.kind === "requested") {
        recordAttentionSent("approval", requested.value.noticed);
        return { approvalId: requested.value.approvalId };
      }
      await reportEnd(request);
      return { outcome: requested.value.ended.outcome };
    },

    /**
     * #386: the run's wait ended: decided, or past its time (`expired`), which expires an approval nobody decided (a
     * decision that came first stands). The run works again, and learns how it was decided.
     */
    async resumeAfterDecision(request: RunRequest, wait: { approvalId: string; expired: boolean }): Promise<Decision> {
      const { approvalId } = wait;
      if (wait.expired) {
        const expired = await expireApproval(deps, authOf(request), { approvalId });
        if (expired.expired) recordApprovalDecision({ decision: "expired", waitedMs: expired.waitedMs });
        recordAttentionSent("approval", expired.noticed);
      }
      const resumed = await resumeAfterDecision(deps, authOf(request), { runId: request.runId, approvalId });
      if (!resumed.ok) throw ApplicationFailure.nonRetryable("The run could not go on", resumed.error.code);
      return resumed.value;
    },

    /**
     * #386 (E5): the approved write, called once: the workflow schedules it with no retry, and a repeated one never
     * calls the server again. `permissionsVersion`, the one the generation that asked began with.
     */
    async executeAction(
      request: RunRequest,
      input: { approvalId: string; permissionsVersion: number },
    ): Promise<ActionResult> {
      // A worker that dies in the middle stops beating, and the workflow marks the action `interrupted`.
      const context = Context.current();
      const beat = setInterval(() => context.heartbeat(), settings.heartbeatIntervalMs);
      let executed: Awaited<ReturnType<typeof executeAction>>;
      try {
        executed = await executeAction(deps, authOf(request), {
          runId: request.runId,
          approvalId: input.approvalId,
          permissionsVersion: input.permissionsVersion,
        });
      } finally {
        clearInterval(beat);
      }
      if (!executed.ok) throw ApplicationFailure.nonRetryable("The run's action could not run", executed.error.code);
      recordActionEnd(executed.value.status, executed.value.outcome);
      // ADR-0168: each execution by the agent's level, what let it run (a person, a rule, the level) and how it ended.
      const path = await approvalPathOf(deps, authOf(request), {
        approvalId: input.approvalId,
        agentId: request.agentId,
      });
      recordToolWrite({ ...path, status: executed.value.status });
      return executed.value;
    },

    /**
     * #387: the run a person stopped ends, with nothing posted: its pending request cancelled, and the actions it
     * executed in its Room's event. The workflow calls it once an action under way ended.
     */
    async endStoppedRun(request: RunRequest): Promise<RunEnd> {
      const ended = await endStoppedRun(deps, authOf(request), { runId: request.runId });
      if (!ended.ok) throw ApplicationFailure.nonRetryable("The stopped run could not end", ended.error.code);
      await reportEnd(request);
      return { outcome: ended.value.outcome };
    },

    /** #386: the execution stopped with its worker, or Temporal gave it up: never tried again (`interrupted`). */
    async interruptAction(request: RunRequest, approvalId: string): Promise<ActionResult> {
      const interrupted = await interruptAction(deps, authOf(request), { runId: request.runId, approvalId });
      if (!interrupted.ok) {
        throw ApplicationFailure.nonRetryable("The run's action could not end", interrupted.error.code);
      }
      if (interrupted.value.status === "interrupted") {
        recordActionEnd("interrupted");
        const path = await approvalPathOf(deps, authOf(request), { approvalId, agentId: request.agentId });
        recordToolWrite({ ...path, status: "interrupted" });
      }
      return interrupted.value;
    },
  };
}

export type RunActivities = ReturnType<typeof createActivities> & ReturnType<typeof createApprovalActivities>;
