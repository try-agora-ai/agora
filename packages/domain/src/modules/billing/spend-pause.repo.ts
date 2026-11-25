import { and, eq, gte, isNull, max, sql } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { spendPause } from "./billing.schema.ts";
import { usageDebit } from "./usage-event.schema.ts";

/** #1370 (ADR-0165): the workspace's open pause of its Routines. */
export type SpendPauseRow = { id: string; spentMillicredits: number; poolMillicredits: number; createdAt: Date };

/**
 * ADR-0165: the workspace's pause lock, held to the end of `tx`: the sweep's read of the last release, its sum and its
 * insert, and an Owner's release, run one after the other, so a sweep never opens a pause over a release it did not see.
 */
export async function lockSpendPause(tx: Tx, scope: WorkspaceScope): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`spend_pause:${scope.workspaceId}`}, 0))`);
}

/** The workspace's pause not yet released, or null. */
export async function findOpenSpendPause(db: Db | Tx, scope: WorkspaceScope): Promise<SpendPauseRow | null> {
  const [row] = await db
    .select({
      id: spendPause.id,
      spentMillicredits: spendPause.spentMillicredits,
      poolMillicredits: spendPause.poolMillicredits,
      createdAt: spendPause.createdAt,
    })
    .from(spendPause)
    .where(and(inWorkspace(spendPause.workspaceId, scope), isNull(spendPause.releasedAt)));
  return row ?? null;
}

/** When an Owner last released a pause of the workspace, or null: the spend before it does not pause again. */
export async function findLastSpendRelease(db: Db | Tx, scope: WorkspaceScope): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(spendPause.releasedAt) })
    .from(spendPause)
    .where(inWorkspace(spendPause.workspaceId, scope));
  return row?.at ?? null;
}

/**
 * Opens a pause, unless one is open: the partial unique index decides, also under a race. True when this call opened
 * it: only that one warns.
 */
export async function insertSpendPause(
  db: Db | Tx,
  scope: WorkspaceScope,
  input: { id: string; spentMillicredits: number; poolMillicredits: number; at: Date },
): Promise<boolean> {
  const rows = await db
    .insert(spendPause)
    .values({
      id: input.id,
      workspaceId: scope.workspaceId,
      spentMillicredits: input.spentMillicredits,
      poolMillicredits: input.poolMillicredits,
      createdAt: input.at,
    })
    .onConflictDoNothing({ target: spendPause.workspaceId, where: sql`${spendPause.releasedAt} is null` })
    .returning({ id: spendPause.id });
  return rows.length > 0;
}

/** Releases the open pause, by `userId`; false when none was open. */
export async function markSpendPauseReleased(
  db: Db | Tx,
  scope: WorkspaceScope,
  input: { userId: string; at: Date },
): Promise<boolean> {
  const rows = await db
    .update(spendPause)
    .set({ releasedAt: input.at, releasedBy: input.userId })
    .where(and(inWorkspace(spendPause.workspaceId, scope), isNull(spendPause.releasedAt)))
    .returning({ id: spendPause.id });
  return rows.length > 0;
}

/**
 * What the workspace spent since `since`: the debits that moved its ledger less their refunds (ADR-0151). A shadow
 * debit moved nothing and does not count.
 */
export async function sumWorkspaceSpendSince(db: Db | Tx, scope: WorkspaceScope, since: Date): Promise<number> {
  const [row] = await db
    .select({
      spent: sql<string>`coalesce(sum(case when ${usageDebit.kind} = 'debit' then ${usageDebit.amountMillicredits} else -${usageDebit.amountMillicredits} end), 0)`,
    })
    .from(usageDebit)
    .where(
      and(inWorkspace(usageDebit.workspaceId, scope), gte(usageDebit.createdAt, since), eq(usageDebit.applied, true)),
    );
  return Number(row?.spent ?? 0);
}
