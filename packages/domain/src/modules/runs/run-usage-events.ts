import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { findAgentVersionById } from "../agents/index.ts";
import { recordRunCallUsage } from "../billing/index.ts";
import { toMicroUsd } from "./run-budget.ts";
import { findRun } from "./runs.repo.ts";

/**
 * #1321 (ADR-0148): how a model's turn records a usage event per call to the model. `attempt` names the attempt of the
 * turn, unique within the Run (the run worker gives the activity's execution, attempt included), so a replay records
 * nothing and a new attempt records only the calls it made itself. `multiplier`, the billing multiplier in force.
 */
export type RunUsageEvents = {
  attempt: string;
  multiplier: number;
  /**
   * Before each call and after each, the calls this attempt made so far and an estimate of what the next one sends:
   * what a reader of a dead worker's heartbeat needs to record the call it left open.
   */
  onCalls?: ((state: AttemptCalls) => void) | undefined;
  /** Each event this attempt recorded, with whether its usage is known: the source of the counter. */
  onRecorded?: ((usageKnown: boolean) => void) | undefined;
};

/** #1321: the calls an attempt of a model's turn made so far, and the input the next one sends, estimated. */
export type AttemptCalls = { calls: number; nextInputTokens: number };

type CallFacts = { runId: string; agentId: string; roomId: string; requestedBy: string; model: string };

/**
 * #1321: the writer of one attempt's usage events. A call's event is written as the call's usage arrives, without
 * holding the turn: the next call does not wait for it, and `settled` waits for every write before the attempt ends.
 * A write that failed fails the attempt there, as the record of what it spent would.
 */
export function attemptUsageRecorder(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  facts: CallFacts,
  events: RunUsageEvents,
  firstInputTokens: number,
) {
  let calls = 0;
  let nextInputTokens = firstInputTokens;
  let failure: { error: unknown } | undefined;
  let aborted = false;
  const writes: Promise<void>[] = [];
  const write = (usage: Parameters<typeof recordRunCallUsage>[2]["usage"]) => {
    calls += 1;
    const call = calls;
    writes.push(
      recordRunCallUsage(deps, auth, {
        ...facts,
        attempt: events.attempt,
        call,
        multiplier: events.multiplier,
        usage,
      }).then(
        (recorded) => {
          if (recorded) events.onRecorded?.(usage.known);
        },
        // Kept for `settled`: a rejection left unhandled until then would stop the worker's process.
        (error: unknown) => {
          failure ??= { error };
        },
      ),
    );
  };
  events.onCalls?.({ calls, nextInputTokens });
  return {
    /** A call whose usage arrived. */
    known(usage: AgentUsage): void {
      write({
        known: true,
        inputTokens: usage.inputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        outputTokens: usage.outputTokens,
        reasoningTokens: usage.reasoningTokens ?? 0,
        costMicroUsd: toMicroUsd(usage.costUsd),
        priceVersion: usage.priceVersion,
        billingPath: usage.billingPath,
      });
      // The next call sends at least what this one read and wrote.
      const sent = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
      nextInputTokens = Math.max(firstInputTokens, sent);
      events.onCalls?.({ calls, nextInputTokens });
    },
    /**
     * The call the turn's signal aborted, whose usage never arrives (ADR-0037): once, whether the runtime heard it as a
     * call or only ended the reply as aborted.
     */
    aborted(): void {
      if (aborted) return;
      aborted = true;
      write({ known: false, sentInputTokens: nextInputTokens });
    },
    async settled(): Promise<void> {
      await Promise.all(writes);
      if (failure) throw failure.error;
    },
  };
}

/**
 * #1321: the calls a dead worker's attempt left without an event, as the heartbeat it kept tells them: the one it left
 * open, unknown with the input it was about to send, and any of the ones before whose write died with it, unknown too.
 * Written by whoever reads that heartbeat (the next attempt, or the Run's end after the last one); the same call is the
 * same event, so both reading it records it once. How many it recorded; none for a Run not in the workspace.
 */
export async function recordLostRunCalls(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; attempt: string; calls: number; nextInputTokens: number; multiplier: number },
): Promise<number> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return 0;
  const version = await findAgentVersionById(deps.db, auth, run.agentVersionId);
  if (!version) return 0;
  const facts = {
    runId: run.id,
    agentId: run.agentId,
    roomId: run.roomId,
    requestedBy: run.requestedBy,
    model: version.model,
    attempt: input.attempt,
    multiplier: input.multiplier,
  };
  let recorded = 0;
  for (let call = 1; call <= input.calls + 1; call += 1) {
    const sentInputTokens = call === input.calls + 1 ? input.nextInputTokens : 0;
    if (await recordRunCallUsage(deps, auth, { ...facts, call, usage: { known: false, sentInputTokens } })) recorded++;
  }
  return recorded;
}
