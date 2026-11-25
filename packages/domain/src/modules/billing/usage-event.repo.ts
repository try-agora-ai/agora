import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, max, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { type UsageSource, usageDebit, usageEvent } from "./usage-event.schema.ts";

export type UsageEventRow = typeof usageEvent.$inferSelect;
type CallMinuteColumn = "callId" | "userId" | "quantityMs" | "windowStart";

/**
 * Inserts the event unless one with its idempotency key is already in the workspace; true when this call inserted it.
 * The unique index decides, so two writers of the same call at once leave one row (ADR-0148).
 */
export async function insertUsageEvent(
  db: Db,
  scope: WorkspaceScope,
  // #1339: the minute's columns stay empty for a use that is no call's minute.
  row: Omit<UsageEventRow, "workspaceId" | CallMinuteColumn> & Partial<Pick<UsageEventRow, CallMinuteColumn>>,
): Promise<boolean> {
  const inserted = await db
    .insert(usageEvent)
    .values({ ...row, workspaceId: scope.workspaceId })
    .onConflictDoNothing({ target: [usageEvent.workspaceId, usageEvent.idempotencyKey] })
    .returning({ id: usageEvent.id });
  return inserted.length > 0;
}

/** The usage events of one Run, in the order they happened. */
export async function selectRunUsageEvents(db: Db, scope: WorkspaceScope, runId: string): Promise<UsageEventRow[]> {
  return db
    .select()
    .from(usageEvent)
    .where(and(inWorkspace(usageEvent.workspaceId, scope), eq(usageEvent.runId, runId)))
    .orderBy(asc(usageEvent.occurredAt), asc(usageEvent.callIndex), asc(usageEvent.id));
}

/**
 * By model, the Runs, the calls and each call's average of the tokens, over the workspace's events of source `run` since
 * `since` and, when given, before `until`. The averages count only the calls whose usage is known; `unknownCalls` says
 * how many were left out.
 */
export async function selectRunUsageProfile(
  db: Db,
  scope: WorkspaceScope,
  since: Date,
  until?: Date,
): Promise<
  {
    model: string;
    runs: number;
    calls: number;
    unknownCalls: number;
    avgInputTokens: number;
    avgCacheReadTokens: number;
    avgCacheWriteTokens: number;
    avgOutputTokens: number;
    avgReasoningTokens: number;
  }[]
> {
  const known = sql`${usageEvent.usageKnown}`;
  // Postgres's avg is numeric and comes back as text through pg; rounded to the token and read as an integer.
  const average = (column: AnyPgColumn) =>
    sql<number>`coalesce(round(avg(${column}) filter (where ${known})), 0)::integer`;
  return db
    .select({
      model: usageEvent.model,
      runs: sql<number>`count(distinct ${usageEvent.runId})::integer`,
      calls: sql<number>`count(*)::integer`,
      unknownCalls: sql<number>`(count(*) filter (where not ${known}))::integer`,
      avgInputTokens: average(usageEvent.inputTokens),
      avgCacheReadTokens: average(usageEvent.cacheReadTokens),
      avgCacheWriteTokens: average(usageEvent.cacheWriteTokens),
      avgOutputTokens: average(usageEvent.outputTokens),
      avgReasoningTokens: average(usageEvent.reasoningTokens),
    })
    .from(usageEvent)
    .where(
      and(
        inWorkspace(usageEvent.workspaceId, scope),
        eq(usageEvent.source, "run"),
        gte(usageEvent.occurredAt, since),
        until === undefined ? undefined : lt(usageEvent.occurredAt, until),
      ),
    )
    .groupBy(usageEvent.model)
    .orderBy(asc(usageEvent.model));
}

/**
 * #1338: by source, the events since `since`, their cost, and the millicredits of their debits (applied or in shadow)
 * less their refunds, matched by the event's key in the same workspace.
 */
export async function selectUsageBySource(
  db: Db,
  scope: WorkspaceScope,
  since: Date,
): Promise<Array<{ source: UsageSource; events: number; costMicroUsd: number; millicredits: number }>> {
  const signed = sql`case when ${usageDebit.kind} = 'refund' then -${usageDebit.amountMillicredits} else ${usageDebit.amountMillicredits} end`;
  const credits = db
    .select({ usageKey: usageDebit.usageKey, millicredits: sql<number>`sum(${signed})`.as("millicredits") })
    .from(usageDebit)
    .where(inWorkspace(usageDebit.workspaceId, scope))
    .groupBy(usageDebit.usageKey)
    .as("credits");
  return db
    .select({
      source: usageEvent.source,
      events: sql<number>`count(*)::integer`,
      // bigint sums come back as text through pg; a workspace's spend fits a double exactly.
      costMicroUsd: sql<number>`coalesce(sum(${usageEvent.costMicroUsd}), 0)::double precision`,
      millicredits: sql<number>`coalesce(sum(${credits.millicredits}), 0)::double precision`,
    })
    .from(usageEvent)
    .leftJoin(credits, eq(credits.usageKey, usageEvent.idempotencyKey))
    .where(and(inWorkspace(usageEvent.workspaceId, scope), gte(usageEvent.occurredAt, since)))
    .groupBy(usageEvent.source)
    .orderBy(asc(usageEvent.source));
}

/**
 * #1339: the latest known minute recorded for one participant's use of a call before `before`, or null. A participant is
 * a person (`userId`), an agent (`agentId`), or the call itself (both null).
 */
export async function selectLatestCallWindowBefore(
  db: Db,
  scope: WorkspaceScope,
  input: { callId: string; source: UsageSource; userId: string | null; agentId: string | null; before: Date },
): Promise<Date | null> {
  const [row] = await db
    .select({ windowStart: usageEvent.windowStart })
    .from(usageEvent)
    .where(
      and(
        inWorkspace(usageEvent.workspaceId, scope),
        eq(usageEvent.callId, input.callId),
        eq(usageEvent.source, input.source),
        input.userId === null ? isNull(usageEvent.userId) : eq(usageEvent.userId, input.userId),
        input.agentId === null ? isNull(usageEvent.agentId) : eq(usageEvent.agentId, input.agentId),
        eq(usageEvent.usageKnown, true),
        lt(usageEvent.windowStart, input.before),
      ),
    )
    .orderBy(desc(usageEvent.windowStart))
    .limit(1);
  return row?.windowStart ?? null;
}

/**
 * #1370 (ADR-0165): the start of the last minute anyone was heard in the call: a person transcribed, or an agent's
 * spoken reply, with time in it. Null when no one spoke yet.
 */
export async function selectLastSpokenCallMinute(db: Db, scope: WorkspaceScope, callId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(usageEvent.windowStart) })
    .from(usageEvent)
    .where(
      and(
        inWorkspace(usageEvent.workspaceId, scope),
        eq(usageEvent.callId, callId),
        inArray(usageEvent.source, ["call_transcription", "call_voice"]),
        eq(usageEvent.usageKnown, true),
        gt(usageEvent.quantityMs, 0),
      ),
    );
  return row?.at ?? null;
}

/** #1339: whether the call has any minute recorded. */
export async function selectCallHasUsage(db: Db, scope: WorkspaceScope, callId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: usageEvent.id })
    .from(usageEvent)
    .where(and(inWorkspace(usageEvent.workspaceId, scope), eq(usageEvent.callId, callId)))
    .limit(1);
  return row !== undefined;
}

/** #1339: the minutes of one call, by minute, source and participant. */
export async function selectCallUsageEvents(db: Db, scope: WorkspaceScope, callId: string): Promise<UsageEventRow[]> {
  return db
    .select()
    .from(usageEvent)
    .where(and(inWorkspace(usageEvent.workspaceId, scope), eq(usageEvent.callId, callId)))
    .orderBy(asc(usageEvent.windowStart), asc(usageEvent.source), asc(usageEvent.idempotencyKey));
}
