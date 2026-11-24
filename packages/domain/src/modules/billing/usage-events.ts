import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { BillingPath } from "../../ports/agent-runtime.ts";
import {
  insertUsageEvent,
  selectRunUsageEvents,
  selectRunUsageProfile,
  type UsageEventRow,
} from "./usage-event.repo.ts";

/** #1321: what is known of one call to the model: its usage as the provider reported it, or only what it sent. */
type CallUsage =
  | {
      known: true;
      inputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      outputTokens: number;
      reasoningTokens: number;
      costMicroUsd: number;
      priceVersion: string | undefined;
      billingPath: BillingPath | undefined;
    }
  /** Aborted, or open when its worker died (ADR-0037): `sentInputTokens`, an estimate of what it sent. */
  | { known: false; sentInputTokens: number };

/** #1321: one call to the model of a Run, as its attempt saw it. Ids and counts only (ADR-0014). */
export type RunCallUsage = {
  runId: string;
  agentId: string;
  roomId: string;
  requestedBy: string;
  model: string;
  /** The attempt of the model's turn the call was made in, unique within the Run (ADR-0148). */
  attempt: string;
  /** The call's position in its attempt, from 1. */
  call: number;
  multiplier: number;
  usage: CallUsage;
};

/** #1321 (ADR-0148): the idempotency key of a call: the same call is the same key, whoever writes it. */
export const runCallKey = (runId: string, attempt: string, call: number): string =>
  `run_${runId}:attempt:${attempt}:call:${call}`;

/**
 * #1321 (ADR-0148): records the usage event of one call to the model of a Run, once: a second write of the same call
 * (a retried write, or the next attempt and the Run's end both reading a dead worker's heartbeat) changes nothing.
 * True when this write recorded it. The log line is the source of the counter of events by source and known usage.
 */
export async function recordRunCallUsage(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  scope: WorkspaceScope,
  input: RunCallUsage,
): Promise<boolean> {
  const now = deps.clock.now();
  const { usage } = input;
  const recorded = await insertUsageEvent(deps.db, scope, {
    id: uuidv7(now),
    source: "run",
    runId: input.runId,
    agentId: input.agentId,
    roomId: input.roomId,
    requestedBy: input.requestedBy,
    model: input.model,
    inputTokens: usage.known ? usage.inputTokens : usage.sentInputTokens,
    cacheReadTokens: usage.known ? usage.cacheReadTokens : 0,
    cacheWriteTokens: usage.known ? usage.cacheWriteTokens : 0,
    outputTokens: usage.known ? usage.outputTokens : 0,
    reasoningTokens: usage.known ? usage.reasoningTokens : 0,
    costMicroUsd: usage.known ? usage.costMicroUsd : 0,
    priceVersion: usage.known ? (usage.priceVersion ?? null) : null,
    billingPath: usage.known ? (usage.billingPath ?? null) : null,
    multiplier: input.multiplier,
    usageKnown: usage.known,
    idempotencyKey: runCallKey(input.runId, input.attempt, input.call),
    callIndex: input.call,
    occurredAt: now,
    createdAt: now,
  });
  // ADR-0014: ids and the closed values only.
  if (recorded) {
    deps.logger.info("usage event recorded", {
      source: "run",
      usageKnown: usage.known,
      runId: `run_${input.runId}`,
      call: input.call,
    });
  }
  return recorded;
}

/** #1321: a usage event of a Run as the domain reads it. */
export type UsageEvent = Omit<UsageEventRow, "workspaceId" | "createdAt" | "callIndex"> & { callIndex: number };

/** #1321: the usage events of one Run of the workspace, in the order they happened; none for a Run of another. */
export async function listRunUsageEvents(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  input: { runId: string },
): Promise<UsageEvent[]> {
  const rows = await selectRunUsageEvents(deps.db, scope, input.runId);
  // `usage_event_run_shape_check`: a Run's event always has its call's position.
  return rows.map(({ workspaceId: _workspace, createdAt: _created, ...event }) => ({
    ...event,
    callIndex: event.callIndex ?? 0,
  }));
}

type RunUsageProfile = Awaited<ReturnType<typeof selectRunUsageProfile>>;

/**
 * #1321: the "typical Run" of the workspace since `since`, by model: how many Runs and calls, and each call's average of
 * input, cache read, cache written, output and reasoning tokens, over the calls whose usage is known. #1340: Manage →
 * Usage reads it for a period, up to `until`.
 */
export async function runUsageProfile(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  input: { since: Date; until?: Date },
): Promise<RunUsageProfile> {
  return selectRunUsageProfile(deps.db, scope, input.since, input.until);
}
