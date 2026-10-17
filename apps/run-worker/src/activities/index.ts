import type { RunRequest } from "@agora/contracts";
import {
  type AgentRuntime,
  AgentRuntimeError,
  type AuthContext,
  afterWork,
  changeRunState,
  type Deps,
  endRunWithoutReply,
  generateRunReply,
  postRunReply,
  type RunFailure,
  type RunLimit,
  type RunOutcome,
  type RunSpent,
  renewAgentWriting,
  reportFinishedRun,
} from "@agora/domain";
import { recordFinishedRun } from "@agora/telemetry";
import { ApplicationFailure, CancelledFailure, Context } from "@temporalio/activity";
import type { RunSettings } from "../config.ts";
import { MODEL_REFUSED, MODEL_UNAVAILABLE } from "../workflows/model-failure.ts";

// Thin activities (skill `arquitetura`): each one calls a use case of @agora/domain and translates its outcome
// into what Temporal understands. The workflows only know their type.

/** Why a run ends without posting, decided before the model is called (#19). */
type EndedBeforeReply = "requester_lost_access" | "agent_not_in_room";

/**
 * What the model's turn delivers to the step that posts it (#18, item 7): the reply's text and the usage, plain
 * values; that the run reached one of its limits, with nothing to post (#20); or that the run ends without a reply.
 */
type GeneratedReply =
  | {
      kind: "reply";
      text: string;
      usage: {
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        totalTokens: number;
        costUsd: number;
      };
    }
  | { kind: "limit_reached"; limit: RunLimit }
  | { kind: "ended"; outcome: EndedBeforeReply };

/**
 * How a run ended (#19, #20): its reply posted, why it did not enter the Room, the limit it stopped at or why it
 * failed. Never the reply itself.
 */
export type RunEnd = { outcome: RunOutcome };

export type ActivityDeps = Pick<Deps, "db" | "redis" | "clock" | "logger"> & { agentRuntime: AgentRuntime };

/** The run acts for the person who asked for it, in their workspace (ADR-0009). */
const authOf = (request: RunRequest): AuthContext => ({
  userId: request.requestedBy,
  workspaceId: request.workspaceId,
  role: request.role,
});

/** The run's writing signal (#19, item 2), by the ids the request carries. */
const writingOf = (request: RunRequest) => ({ roomId: request.roomId, agentId: request.agentId, runId: request.runId });

export function createActivities(deps: ActivityDeps, settings: RunSettings) {
  /** #22: the run just ended: its metrics, and the alert of its workspace's daily cost. */
  const reportEnd = async (request: RunRequest): Promise<void> => {
    const report = await reportFinishedRun(deps, authOf(request), {
      runId: request.runId,
      dailyCostAlertMicroUsd: settings.dailyCostAlertMicroUsd,
    });
    if (report) recordFinishedRun(report);
  };
  return {
    /** The worker's settings for a run, recorded in the history by a local activity: the workflow reads no config. */
    async runSettings(): Promise<RunSettings> {
      return { ...settings };
    },

    /** The run works, and the Room sees its agent writing. */
    async markRunWorking(request: RunRequest): Promise<void> {
      const moved = await changeRunState(deps, authOf(request), { runId: request.runId, status: "working" });
      // Neither comes right on another try: the run is gone from the workspace, or a step ran out of order.
      if (!moved.ok) throw ApplicationFailure.nonRetryable("The run could not become working", moved.error.code);
    },

    /**
     * #19, items 3 to 5: the reply enters the Room once, through `checkBeforePost`, and only then is the run done. A
     * retry finds the message it already wrote.
     */
    async postReply(request: RunRequest, text: string): Promise<RunEnd> {
      const posted = await postRunReply(deps, authOf(request), { runId: request.runId, text });
      if (!posted.ok) throw ApplicationFailure.nonRetryable("The run's reply could not be posted", posted.error.code);
      await reportEnd(request);
      return { outcome: posted.value.outcome };
    },

    /** The run ends without posting, and records why (#19): or it stopped at a limit, or it failed (#20). */
    async endRun(request: RunRequest, outcome: EndedBeforeReply | RunLimit | RunFailure): Promise<RunEnd> {
      const ended = await endRunWithoutReply(deps, authOf(request), { runId: request.runId, outcome });
      if (!ended.ok) throw ApplicationFailure.nonRetryable("The run could not end", ended.error.code);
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
     */
    async generateReply(request: RunRequest): Promise<GeneratedReply> {
      const context = Context.current();
      let spent = spentOf(context.info.heartbeatDetails);
      let spentAt = deps.clock.now().getTime();
      // A call to the model can outlast many beats without telling `onSpent`: each beat adds the time worked since
      // the last `spent`, so a worker that dies in the middle of the call does not give it back (ADR-0036).
      const spentNow = () => afterWork(spent, deps.clock.now().getTime() - spentAt);
      // The same clock keeps the Room's line of the agent writing alive (#19, item 2): a worker that dies stops both.
      const beat = setInterval(() => {
        context.heartbeat(spentNow());
        void renewAgentWriting(deps, writingOf(request));
      }, settings.heartbeatIntervalMs);
      const fields = { runId: `run_${request.runId}`, attempt: context.info.attempt };
      try {
        const generated = await generateRunReply(deps, authOf(request), {
          runId: request.runId,
          contextTokens: settings.contextTokens,
          signal: context.cancellationSignal,
          limits: settings.limits,
          spent,
          onSpent: (next) => {
            spent = next;
            spentAt = deps.clock.now().getTime();
            context.heartbeat(spent);
          },
        });
        if (context.cancellationSignal.aborted) throw cancelled(context);
        if (!generated.ok) {
          if (generated.error.code === "run_not_found") {
            throw ApplicationFailure.nonRetryable("The run was not found", generated.error.code);
          }
          return { kind: "ended", outcome: generated.error.code };
        }
        if (generated.value.kind === "limit_reached") return { kind: "limit_reached", limit: generated.value.limit };
        const { text, usage } = generated.value;
        // Built here, small and plain: what crosses Temporal's serialization is exactly this (#18, item 12).
        return {
          kind: "reply",
          text,
          usage: {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            totalTokens: usage.totalTokens,
            costUsd: usage.costUsd,
          },
        };
      } catch (error) {
        // The outcome of a cancellation is told by Temporal's reason, not by what the model said (spike #7).
        if (context.cancellationSignal.aborted) throw cancelled(context);
        if (!(error instanceof AgentRuntimeError)) throw error;
        deps.logger.warn("run model call failed", { ...fields, status: error.status, retryable: error.retryable });
        // A refusal of the provider (400, 401, 404…) is not retried; a failure for now (429, 5xx, network) is, up to
        // the maximum of attempts.
        throw error.retryable
          ? ApplicationFailure.retryable(error.message, MODEL_UNAVAILABLE)
          : ApplicationFailure.nonRetryable(error.message, MODEL_REFUSED);
      } finally {
        clearInterval(beat);
      }
    },
  };
}

/** What the attempts before this one spent, from the last heartbeat Temporal kept; nothing on the first attempt. */
function spentOf(details: unknown): RunSpent {
  const value = (name: string): number => {
    const field = typeof details === "object" && details !== null ? Reflect.get(details, name) : undefined;
    return typeof field === "number" && Number.isFinite(field) && field >= 0 ? field : 0;
  };
  return { steps: value("steps"), activeMs: value("activeMs"), costMicroUsd: value("costMicroUsd") };
}

/**
 * Both reasons end the attempt as cancelled: asked for (`cancelRequested`), the run stops; the worker shutting down
 * (`workerShutdown`), Temporal retries it on another worker.
 */
function cancelled(context: Context): CancelledFailure {
  const reason = context.cancellationDetails?.workerShutdown ? "the worker is shutting down" : "it was cancelled";
  return new CancelledFailure(`The model's turn stopped: ${reason}`);
}

export type RunActivities = ReturnType<typeof createActivities>;
