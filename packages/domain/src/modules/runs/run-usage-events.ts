import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { findAgentVersionById } from "../agents/index.ts";
import { debitRunCall, recordRunCallUsage } from "../billing/index.ts";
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
  /** Each change of the attempt's calls: what a reader of its heartbeat needs to record what it could not. */
  onCalls?: ((state: AttemptCalls) => void) | undefined;
  /** Each event this attempt recorded, with whether its usage is known: the source of the counter. */
  onRecorded?: ((usageKnown: boolean) => void) | undefined;
  /** ADR-0151: each debit of this attempt that moved the ledger, with the workspace's spendable credits after it. */
  onDebited?: ((available: number) => void) | undefined;
};

type CallUsage = Parameters<typeof recordRunCallUsage>[2]["usage"];

/** #1321: a call whose event this attempt has not seen committed, with what it knows of its usage. */
type PendingCall = { call: number; usage: CallUsage };

/**
 * #1321: the calls of an attempt of a model's turn so far. `requestOpen`, a request to the provider is in flight (from
 * its start to the moment its usage is heard): only that one is a call whose usage a dead worker never reported.
 * `pending`, the calls whose event was not seen committed, a failed write included. `nextInputTokens`, an estimate of
 * what the next call sends.
 */
type AttemptCalls = { calls: number; nextInputTokens: number; requestOpen: boolean; pending: PendingCall[] };

type CallFacts = { runId: string; agentId: string; roomId: string; requestedBy: string; model: string };

/**
 * #1321: the writer of one attempt's usage events. A call's event is written as the call's usage arrives, without
 * holding the turn: the next call does not wait for it, and `settled` waits for every write before the attempt ends.
 * A write that failed fails the attempt there, as the record of what it spent would; the call stays in `pending`, which
 * the heartbeat carries, so whoever reads it records the call under the same key, with the usage it had.
 */
export function attemptUsageRecorder(
  deps: Pick<Deps, "db" | "clock" | "logger" | "billing">,
  auth: AuthContext,
  facts: CallFacts,
  events: RunUsageEvents,
  firstInputTokens: number,
) {
  let calls = 0;
  let nextInputTokens = firstInputTokens;
  let requestOpen = false;
  let failure: { error: unknown } | undefined;
  const pending = new Map<number, CallUsage>();
  const writes: Promise<void>[] = [];
  const tell = () =>
    events.onCalls?.({
      calls,
      nextInputTokens,
      requestOpen,
      pending: [...pending].map(([call, usage]) => ({ call, usage })),
    });
  const write = (usage: CallUsage) => {
    calls += 1;
    requestOpen = false;
    // The call's position in the attempt; an in-memory map, never a row of the `call` table (ADR-0024).
    const position = calls;
    pending.set(position, usage);
    const call = { ...facts, attempt: events.attempt, call: position, multiplier: events.multiplier, usage };
    writes.push(
      // ADR-0151: the call's debit follows its event, under its key; the call stays pending until both landed.
      recordRunCallUsage(deps, auth, call)
        .then(async (recorded) => {
          const { available } = await debitRunCall(deps, auth, call);
          return { recorded, available };
        })
        .then(
          ({ recorded, available }) => {
            pending.delete(position);
            tell();
            if (recorded) events.onRecorded?.(usage.known);
            if (available !== null) events.onDebited?.(available);
          },
          // Kept for `settled`: a rejection left unhandled until then would stop the worker's process.
          (error: unknown) => {
            failure ??= { error };
          },
        ),
    );
  };
  tell();
  return {
    /** A request to the provider starts: until its usage is heard, it is the call a dead worker would leave open. */
    request(): void {
      requestOpen = true;
      tell();
    },
    /** A call whose usage arrived. */
    known(usage: AgentUsage): void {
      // The next call sends at least what this one read and wrote.
      const sent = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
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
      nextInputTokens = Math.max(firstInputTokens, sent);
      tell();
    },
    /**
     * The turn's signal aborted it (ADR-0037): the request in flight, if any, is a call whose usage never arrives,
     * recorded once whether the runtime heard it as a call or only ended the reply. An abort between requests (a tool
     * running) made no call.
     */
    aborted(): void {
      if (!requestOpen) return;
      write({ known: false, sentInputTokens: nextInputTokens });
      tell();
    },
    async settled(): Promise<void> {
      await Promise.all(writes);
      if (failure) throw failure.error;
    },
  };
}

/**
 * #1321: what an attempt left without an event, as the heartbeat it kept tells it: the calls whose event was not seen
 * committed, with the usage they had; when its worker died (`workerDied`), any call before whose write died with it,
 * unknown, and the request it left in flight, unknown with the input it was about to send. Written by whoever reads
 * that heartbeat (the next attempt, or the Run's end after the last one); the same call is the same key, so both
 * reading it records it once. How many it recorded of each; none for a Run not in the workspace.
 */
export async function recordLostRunCalls(
  deps: Pick<Deps, "db" | "clock" | "logger" | "billing">,
  auth: AuthContext,
  input: {
    runId: string;
    attempt: string;
    calls: number;
    nextInputTokens: number;
    requestOpen: boolean;
    pending: PendingCall[];
    workerDied: boolean;
    multiplier: number;
  },
): Promise<{ known: number; unknown: number }> {
  const recorded = { known: 0, unknown: 0 };
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return recorded;
  const version = await findAgentVersionById(deps.db, auth, run.agentVersionId);
  if (!version) return recorded;
  const facts = {
    runId: run.id,
    agentId: run.agentId,
    roomId: run.roomId,
    requestedBy: run.requestedBy,
    model: version.model,
    attempt: input.attempt,
    multiplier: input.multiplier,
  };
  const record = async (call: number, usage: CallUsage) => {
    const inserted = await recordRunCallUsage(deps, auth, { ...facts, call, usage });
    // ADR-0151: debited under the call's key, once, whether this reader or the attempt wrote the event.
    await debitRunCall(deps, auth, { ...facts, call, usage });
    if (inserted) {
      if (usage.known) recorded.known += 1;
      else recorded.unknown += 1;
    }
  };
  // The usage each call had first: a call whose usage was known is never recorded unknown.
  for (const { call, usage } of input.pending) await record(call, usage);
  if (!input.workerDied) return recorded;
  for (let call = 1; call <= input.calls; call += 1) await record(call, { known: false, sentInputTokens: 0 });
  if (input.requestOpen) await record(input.calls + 1, { known: false, sentInputTokens: input.nextInputTokens });
  return recorded;
}

/** #1321: the pending calls a heartbeat carries, as Temporal hands them back: anything else is dropped. */
export function pendingCallsOf(value: unknown): PendingCall[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): PendingCall[] => {
    const call = field(item, "call");
    const usage = usageOf(field(item, "usage"));
    return isCount(call) && call >= 1 && usage ? [{ call, usage }] : [];
  });
}

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function usageOf(value: unknown): CallUsage | undefined {
  const known = field(value, "known");
  if (known === false) {
    const sentInputTokens = field(value, "sentInputTokens");
    return isCount(sentInputTokens) ? { known: false, sentInputTokens } : undefined;
  }
  if (known !== true) return undefined;
  const inputTokens = field(value, "inputTokens");
  const cacheReadTokens = field(value, "cacheReadTokens");
  const cacheWriteTokens = field(value, "cacheWriteTokens");
  const outputTokens = field(value, "outputTokens");
  const reasoningTokens = field(value, "reasoningTokens");
  const costMicroUsd = field(value, "costMicroUsd");
  if (
    !isCount(inputTokens) ||
    !isCount(cacheReadTokens) ||
    !isCount(cacheWriteTokens) ||
    !isCount(outputTokens) ||
    !isCount(reasoningTokens) ||
    !isCount(costMicroUsd)
  )
    return undefined;
  const priceVersion = field(value, "priceVersion");
  const billingPath = field(value, "billingPath");
  return {
    known: true,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    costMicroUsd,
    priceVersion: typeof priceVersion === "string" ? priceVersion : undefined,
    billingPath: billingPath === "api" || billingPath === "subscription" ? billingPath : undefined,
  };
}
