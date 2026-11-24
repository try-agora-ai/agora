import { and, gt, gte, lt, not, or, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { runHasUsageEvents } from "../billing/index.ts";
import { run } from "./runs.schema.ts";

// #1348 (ADR-0156): the Runs from before the usage events (ADR-0148) have what they spent on their own row only. Usage
// counts each of them once, by that row, as an estimate: never billed, never written as a usage event.

/**
 * The millicredits a Run's cost is estimated at: its cost at the multiplier, in hundredths, rounded up once, as a
 * debit is (ADR-0151, `creditsOf`); a Run by the subscription costs none, as its calls would have (ADR-0145).
 */
const millicreditsOf = (hundredths: number) =>
  sql<number>`coalesce(sum(case when ${run.billingPath} = 'subscription' then 0
    else (${run.costMicroUsd} * ${hundredths}::bigint + 999) / 1000 end), 0)::bigint`.mapWith(Number);

/**
 * The workspace's Runs asked for in the period that called the model and have no usage event, each day cut at midnight
 * in `timeZone`; in all, by day, by every agent and every person, and what they cost the provider.
 */
export async function sumRunsWithoutUsageEvents(
  db: Db,
  auth: AuthContext,
  query: { from: Date; to: Date; timeZone: string; multiplier: number },
) {
  const sum = {
    count: sql<number>`count(*)::integer`,
    millicredits: millicreditsOf(Math.round(query.multiplier * 100)),
  };
  const where: SQL | undefined = and(
    inWorkspace(run.workspaceId, auth),
    gte(run.createdAt, query.from),
    lt(run.createdAt, query.to),
    // A Run that never reached the model is no use, as it has no usage event after #1321 either.
    or(gt(run.costMicroUsd, 0), gt(run.inputTokens, 0), gt(run.unknownUsageCalls, 0)),
    not(runHasUsageEvents(run.workspaceId, run.id)),
  );
  const day = sql<string>`to_char(${run.createdAt} at time zone ${query.timeZone}, 'YYYY-MM-DD')`;
  const cost = sql<number>`coalesce(sum(${run.costMicroUsd}), 0)::bigint`.mapWith(Number);
  const [[total], days, agents, people] = await Promise.all([
    db
      .select({ ...sum, costMicroUsd: cost })
      .from(run)
      .where(where),
    // By position: the time zone is a parameter, and two placeholders would not be the same expression to Postgres.
    db
      .select({ day, ...sum })
      .from(run)
      .where(where)
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select({ agentId: run.agentId, ...sum })
      .from(run)
      .where(where)
      .groupBy(run.agentId),
    db
      .select({ userId: run.requestedBy, ...sum })
      .from(run)
      .where(where)
      .groupBy(run.requestedBy),
  ]);
  // An aggregate without group by always answers one row.
  if (!total) throw new Error("the sum of the runs without usage events answered no row");
  const { costMicroUsd, ...all } = total;
  return { total: all, costMicroUsd, days, agents, people };
}
