import { and, desc, eq, gte, isNotNull, lt, type SQL, sql } from "drizzle-orm";
import { alias, type PgColumn } from "drizzle-orm/pg-core";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { usageDebit, usageEvent } from "./usage-event.schema.ts";

export type CreditPeriod = { from: Date; to: Date };

const refund = alias(usageDebit, "usage_refund");

/**
 * ADR-0151: what a use cost in credits is its debit, the shadow one included, less its refund. A use without a debit
 * (written before the debits existed) cost none. Bigint sums come back as text through pg, read as numbers: a workspace
 * spends far below 2^53 millicredits.
 */
const creditSum = {
  count: sql<number>`count(*)::integer`,
  millicredits:
    sql<number>`coalesce(sum(coalesce(${usageDebit.amountMillicredits}, 0) - coalesce(${refund.amountMillicredits}, 0)), 0)::bigint`.mapWith(
      Number,
    ),
};

/**
 * #1348 (ADR-0156): whether the Run of the row `runId` names has any usage event, as a condition for another module's
 * query: the Runs module counts a Run without one by what the Run spent. Served by `(workspace_id, run_id)`.
 */
export function runHasUsageEvents(workspaceId: PgColumn, runId: PgColumn): SQL {
  return sql`exists (select 1 from ${usageEvent} where ${usageEvent.workspaceId} = ${workspaceId}
    and ${usageEvent.runId} = ${runId})`;
}

/** The workspace's usage events of the period, each with its debit and refund, ready to be grouped. */
function eventsOf<Columns extends Record<string, SQL.Aliased | SQL | PgColumn>>(
  db: Db,
  scope: WorkspaceScope,
  period: CreditPeriod,
  columns: Columns,
  only?: SQL,
) {
  return db
    .select({ ...columns, ...creditSum })
    .from(usageEvent)
    .leftJoin(
      usageDebit,
      and(
        eq(usageDebit.workspaceId, usageEvent.workspaceId),
        eq(usageDebit.kind, "debit"),
        eq(usageDebit.usageKey, usageEvent.idempotencyKey),
      ),
    )
    .leftJoin(
      refund,
      and(
        eq(refund.workspaceId, usageEvent.workspaceId),
        eq(refund.kind, "refund"),
        eq(refund.usageKey, usageEvent.idempotencyKey),
      ),
    )
    .where(
      and(
        inWorkspace(usageEvent.workspaceId, scope),
        gte(usageEvent.occurredAt, period.from),
        lt(usageEvent.occurredAt, period.to),
        only,
      ),
    );
}

/**
 * #1340: the period's credits, in all, by day (cut at midnight in `timeZone`), by the `top` agents and people that spent
 * the most (#1348: all of them with `top` null), and by source; and what the uses cost the provider, in micro-dollars.
 * Ids and sums only (ADR-0014).
 */
export async function sumCreditUsage(
  db: Db,
  scope: WorkspaceScope,
  period: CreditPeriod,
  timeZone: string,
  top: number | null,
) {
  const day = sql<string>`to_char(${usageEvent.occurredAt} at time zone ${timeZone}, 'YYYY-MM-DD')`;
  const cost = sql<number>`coalesce(sum(${usageEvent.costMicroUsd}), 0)::bigint`.mapWith(Number);
  // #1338: a use outside a Run may have no agent (the memory, an assist) or no person (the memory): it counts in the
  // total, the days and its source, not among the agents or the people.
  const byAgent = eventsOf(
    db,
    scope,
    period,
    { agentId: sql<string>`${usageEvent.agentId}` },
    isNotNull(usageEvent.agentId),
  )
    .groupBy(usageEvent.agentId)
    .orderBy(desc(creditSum.millicredits), desc(creditSum.count), usageEvent.agentId)
    .$dynamic();
  const byPerson = eventsOf(
    db,
    scope,
    period,
    { userId: sql<string>`${usageEvent.requestedBy}` },
    isNotNull(usageEvent.requestedBy),
  )
    .groupBy(usageEvent.requestedBy)
    .orderBy(desc(creditSum.millicredits), desc(creditSum.count), usageEvent.requestedBy)
    .$dynamic();
  const [[total], days, agents, people, sources] = await Promise.all([
    eventsOf(db, scope, period, { costMicroUsd: cost }),
    // By position: the time zone is a parameter, and two placeholders would not be the same expression to Postgres.
    eventsOf(db, scope, period, { day }).groupBy(sql`1`).orderBy(sql`1`),
    top === null ? byAgent : byAgent.limit(top),
    top === null ? byPerson : byPerson.limit(top),
    eventsOf(db, scope, period, { source: usageEvent.source }).groupBy(usageEvent.source).orderBy(usageEvent.source),
  ]);
  // An aggregate without group by always answers one row.
  if (!total) throw new Error("the sum of the usage events answered no row");
  return {
    total: { count: total.count, millicredits: total.millicredits },
    costMicroUsd: total.costMicroUsd,
    days,
    agents,
    people,
    sources,
  };
}
