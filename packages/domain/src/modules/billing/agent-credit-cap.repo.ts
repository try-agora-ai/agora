import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { type AgentCapMode, agentCreditCap } from "./billing.schema.ts";
import { usageDebit, usageEvent } from "./usage-event.schema.ts";

export type AgentCapRow = {
  agentId: string;
  mode: AgentCapMode;
  dailyCredits: number | null;
  cycleCredits: number | null;
};

const capColumns = {
  agentId: agentCreditCap.agentId,
  mode: agentCreditCap.mode,
  dailyCredits: agentCreditCap.dailyCredits,
  cycleCredits: agentCreditCap.cycleCredits,
};

export async function findAgentCreditCap(db: Db | Tx, scope: WorkspaceScope, agentId: string) {
  const [row] = await db
    .select(capColumns)
    .from(agentCreditCap)
    .where(and(inWorkspace(agentCreditCap.workspaceId, scope), eq(agentCreditCap.agentId, agentId)));
  return row ?? null;
}

export async function listAgentCreditCapRows(db: Db | Tx, scope: WorkspaceScope): Promise<AgentCapRow[]> {
  return db.select(capColumns).from(agentCreditCap).where(inWorkspace(agentCreditCap.workspaceId, scope));
}

/** One row per agent: a second write of the same agent changes the first, also when both come at once. */
export async function upsertAgentCreditCap(
  db: Db | Tx,
  scope: WorkspaceScope,
  cap: AgentCapRow & { id: string; updatedBy: string; at: Date },
): Promise<void> {
  const { id, at, ...rest } = cap;
  await db
    .insert(agentCreditCap)
    .values({ id, workspaceId: scope.workspaceId, ...rest, updatedAt: at, createdAt: at })
    .onConflictDoUpdate({
      target: [agentCreditCap.workspaceId, agentCreditCap.agentId],
      set: {
        mode: rest.mode,
        dailyCredits: rest.dailyCredits,
        cycleCredits: rest.cycleCredits,
        updatedBy: rest.updatedBy,
        updatedAt: at,
      },
    });
}

/**
 * #1369 (ADR-0164): what each of `agentIds` spent since `since`, in millicredits: the debits that moved the ledger, less
 * their refunds, of the usage events of the agent (its Runs and its minutes in calls). A shadow debit moved nothing,
 * and counts nothing.
 */
export async function sumAgentSpendSince(
  db: Db | Tx,
  scope: WorkspaceScope,
  agentIds: string[],
  since: Date,
): Promise<Map<string, number>> {
  if (agentIds.length === 0) return new Map();
  const rows = await db
    .select({
      agentId: usageEvent.agentId,
      spent: sql<string>`coalesce(sum(case when ${usageDebit.kind} = 'debit' then ${usageDebit.amountMillicredits} else -${usageDebit.amountMillicredits} end), 0)`,
    })
    .from(usageEvent)
    .innerJoin(
      usageDebit,
      and(eq(usageDebit.workspaceId, usageEvent.workspaceId), eq(usageDebit.usageKey, usageEvent.idempotencyKey)),
    )
    .where(
      and(
        inWorkspace(usageEvent.workspaceId, scope),
        inArray(usageEvent.agentId, agentIds),
        gte(usageEvent.occurredAt, since),
        eq(usageDebit.applied, true),
      ),
    )
    .groupBy(usageEvent.agentId);
  return new Map(rows.flatMap((row) => (row.agentId === null ? [] : [[row.agentId, Number(row.spent)]])));
}
