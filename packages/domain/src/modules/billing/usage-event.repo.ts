import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { usageEvent } from "./usage-event.schema.ts";

export type UsageEventRow = typeof usageEvent.$inferSelect;

/**
 * Inserts the event unless one with its idempotency key is already in the workspace; true when this call inserted it.
 * The unique index decides, so two writers of the same call at once leave one row (ADR-0148).
 */
export async function insertUsageEvent(
  db: Db,
  scope: WorkspaceScope,
  row: Omit<UsageEventRow, "workspaceId">,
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
