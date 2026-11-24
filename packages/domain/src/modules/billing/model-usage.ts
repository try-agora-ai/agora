import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { debitUsage, hasModelCredits } from "./usage-debits.ts";
import { insertUsageEvent, selectUsageBySource } from "./usage-event.repo.ts";
import type { UsageSource } from "./usage-event.schema.ts";

// #1338: the calls to the model outside a Run (the Room memory's maintenance, a turn judge, a call's notes, the Output
// Checker, an assist of an editor) are measured and billed as a Run's are (ADR-0148, ADR-0151): one usage event per
// call, priced by Agora's table, and its debit, in shadow with `BILLING_ENFORCEMENT=off`.

/** The multiplier of the founder's decision (ADR-0145), when the service set none. */
const DEFAULT_MULTIPLIER = 3;

/** #1338: one call to the model outside a Run, as it ended, with what it is about. Ids and counts only (ADR-0014). */
export type ModelCallUsage = {
  source: Exclude<UsageSource, "run">;
  /** What the call is about, as the key names it: `room_<id>`, `call_<id>`, `run_<id>`, an ask's id. */
  subject: string;
  /** The execution the call was made in: a Temporal activity's attempt, or an ask's own id. */
  attempt: string;
  /** The call's position in its execution, from 1. */
  call: number;
  model: string;
  usage: AgentUsage;
  runId?: string | undefined;
  agentId?: string | undefined;
  roomId?: string | undefined;
  requestedBy?: string | undefined;
};

/** #1338: the idempotency key of a call outside a Run: the same call is the same key, however often it is written. */
const modelCallKey = (input: Pick<ModelCallUsage, "source" | "subject" | "attempt" | "call">): string =>
  `${input.source}:${input.subject}:attempt:${input.attempt}:call:${input.call}`;

/**
 * #1338: records the usage event of one call to the model outside a Run, once, then its debit by the same key, as for a
 * call of a Run: written again, the call changes nothing. True when this write recorded the event. The log line and
 * `deps.billing.onUsageEvent` are the counter of events by source.
 */
export async function recordModelUsage(
  deps: Pick<Deps, "db" | "clock" | "logger" | "billing">,
  scope: WorkspaceScope,
  input: ModelCallUsage,
): Promise<boolean> {
  const now = deps.clock.now();
  const { usage } = input;
  const key = modelCallKey(input);
  const costMicroUsd = Math.round(usage.costUsd * 1_000_000);
  const multiplier = deps.billing?.multiplier ?? DEFAULT_MULTIPLIER;
  const recorded = await insertUsageEvent(deps.db, scope, {
    id: uuidv7(now),
    source: input.source,
    runId: input.runId ?? null,
    agentId: input.agentId ?? null,
    roomId: input.roomId ?? null,
    requestedBy: input.requestedBy ?? null,
    model: input.model,
    inputTokens: usage.inputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens ?? 0,
    costMicroUsd,
    priceVersion: usage.priceVersion ?? null,
    billingPath: usage.billingPath ?? null,
    multiplier,
    usageKnown: true,
    idempotencyKey: key,
    callIndex: input.call,
    occurredAt: now,
    createdAt: now,
  });
  // ADR-0014: the source and the closed values only; the subject is an id, never what was said.
  if (recorded) {
    deps.logger.info("usage event recorded", { source: input.source, usageKnown: true, call: input.call });
    deps.billing?.onUsageEvent?.(input.source);
  }
  await debitUsage(deps, scope, {
    usageKey: key,
    runId: input.runId ?? null,
    multiplier,
    usage: { known: true, costMicroUsd, billingPath: usage.billingPath },
    log: { source: input.source, call: input.call },
  });
  return recorded;
}

/**
 * #1338: what the workspace's uses since `since` cost, by source: how many events, their cost in millionths of a
 * dollar, and the millicredits their debits took from the ledger or would have in shadow, less what was refunded. For
 * the Billing screen.
 */
export async function usageCostBySource(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  input: { since: Date },
): Promise<Array<{ source: UsageSource; events: number; costMicroUsd: number; millicredits: number }>> {
  return selectUsageBySource(deps.db, scope, input.since);
}

/**
 * #1338: each call to the model an assist made, a usage event of the workspace, keyed by the ask's own id: an ask is
 * taken from Valkey once, so its calls are written once. `room`, the Room of a draft's rewrite.
 */
export async function recordAssistUsage(
  deps: Pick<Deps, "db" | "clock" | "logger" | "billing">,
  ask: { workspaceId: string; userId: string; requestId: string; roomId?: string | undefined },
  calls: { model: string | null; used: AgentUsage[] },
): Promise<void> {
  const { model, used } = calls;
  if (model === null) return;
  for (const [index, usage] of used.entries()) {
    await recordModelUsage(
      deps,
      { workspaceId: ask.workspaceId },
      {
        source: "assist",
        subject: `user_${ask.userId}`,
        attempt: ask.requestId,
        call: index + 1,
        model,
        usage,
        requestedBy: ask.userId,
        roomId: ask.roomId,
      },
    );
  }
}

/**
 * #1338: the turn's judge, or none when the workspace is out of credits with the billing switch on: without a judge, a
 * line the rules leave open stays between the people (ADR-0117), and the next line asks again, once credits came in.
 */
export async function judgeWithCredits<Judge>(
  deps: Pick<Deps, "db" | "billing" | "logger">,
  scope: WorkspaceScope,
  judge: Judge | undefined,
): Promise<Judge | undefined> {
  if (judge === undefined || (await hasModelCredits(deps, scope))) return judge;
  deps.logger.info("turn judge paused", { reason: "out_of_credits" });
  return undefined;
}
