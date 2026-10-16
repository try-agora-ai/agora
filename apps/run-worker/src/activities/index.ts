import type { RunRequest } from "@agora/contracts";
import {
  type AgentRuntime,
  AgentRuntimeError,
  type AuthContext,
  changeRunState,
  type Deps,
  generateRunReply,
} from "@agora/domain";
import { ApplicationFailure, CancelledFailure, Context } from "@temporalio/activity";
import type { RunSettings } from "../config.ts";

// Thin activities (skill `arquitetura`): each one calls a use case of @agora/domain and translates its outcome
// into what Temporal understands. The workflows only know their type.

/** What a run delivers to the step that posts it (#18, item 7): the reply's text and the usage, plain values. */
export type RunReply = {
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
    costUsd: number;
  };
};

export type ActivityDeps = Pick<Deps, "db" | "redis" | "clock" | "logger"> & { agentRuntime: AgentRuntime };

/** The run acts for the person who asked for it, in their workspace (ADR-0009). */
const authOf = (request: RunRequest): AuthContext => ({
  userId: request.requestedBy,
  workspaceId: request.workspaceId,
  role: request.role,
});

async function moveRun(deps: ActivityDeps, request: RunRequest, status: "working" | "done"): Promise<void> {
  const moved = await changeRunState(deps, authOf(request), { runId: request.runId, status });
  // Neither comes right on another try: the run is gone from the workspace, or a step ran out of order.
  if (!moved.ok) throw ApplicationFailure.nonRetryable(`The run could not become ${status}`, moved.error.code);
}

export function createActivities(deps: ActivityDeps, settings: RunSettings) {
  return {
    /** The worker's settings for a run, recorded in the history by a local activity: the workflow reads no config. */
    async runSettings(): Promise<RunSettings> {
      return { ...settings };
    },

    async markRunWorking(request: RunRequest): Promise<void> {
      await moveRun(deps, request, "working");
    },

    async markRunDone(request: RunRequest): Promise<void> {
      await moveRun(deps, request, "done");
    },

    /**
     * The model's turn (#18, items 9 to 12). It has no effect outside: it only returns, and a retry generates again.
     * The heartbeat goes by the clock, not by token, because Temporal hands a cancellation to an activity only in
     * the answer to one; the cancellation reaches the model through the signal.
     */
    async generateReply(request: RunRequest): Promise<RunReply> {
      const context = Context.current();
      const beat = setInterval(() => context.heartbeat(), settings.heartbeatIntervalMs);
      const fields = { runId: `run_${request.runId}`, attempt: context.info.attempt };
      try {
        const generated = await generateRunReply(deps, authOf(request), {
          runId: request.runId,
          contextTokens: settings.contextTokens,
          signal: context.cancellationSignal,
        });
        if (context.cancellationSignal.aborted) throw cancelled(context);
        if (!generated.ok) throw ApplicationFailure.nonRetryable("The run was not found", generated.error.code);
        const { text, usage } = generated.value;
        // Built here, small and plain: what crosses Temporal's serialization is exactly this (#18, item 12).
        return {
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
          ? ApplicationFailure.retryable(error.message, "ModelUnavailable")
          : ApplicationFailure.nonRetryable(error.message, "ModelRefused");
      } finally {
        clearInterval(beat);
      }
    },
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

export type RunActivities = ReturnType<typeof createActivities>;
