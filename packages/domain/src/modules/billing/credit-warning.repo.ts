import { gte } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { type CreditWarningThreshold, creditBalance, creditWarning } from "./billing.schema.ts";

/**
 * ADR-0160: writes each of `thresholds` the workspace reached in the cycle that started at `cycleStartedAt`, and answers
 * the ones that were not written before: only those are warned of. The unique index decides, also under a race.
 */
export async function insertCreditWarnings(
  db: Db,
  scope: WorkspaceScope,
  input: { cycleStartedAt: Date; thresholds: readonly CreditWarningThreshold[]; now: Date },
): Promise<CreditWarningThreshold[]> {
  if (input.thresholds.length === 0) return [];
  const rows = await db
    .insert(creditWarning)
    .values(
      input.thresholds.map((threshold) => ({
        id: uuidv7(input.now),
        workspaceId: scope.workspaceId,
        cycleStartedAt: input.cycleStartedAt,
        threshold,
        createdAt: input.now,
      })),
    )
    .onConflictDoNothing({
      target: [creditWarning.workspaceId, creditWarning.cycleStartedAt, creditWarning.threshold],
    })
    .returning({ threshold: creditWarning.threshold });
  return rows.map((row) => row.threshold);
}

/**
 * ADR-0160: crosses workspaces on purpose, for the warning sweep: the workspaces whose balance moved since `since` (a
 * debit, a grant, an expiry), one row each in `credit_balance`; each is then read within its own scope.
 */
export async function dangerouslyListWorkspacesWithBalanceMovedSince(db: Db, since: Date): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: creditBalance.workspaceId })
    .from(creditBalance)
    .where(gte(creditBalance.updatedAt, since));
  return rows.map((row) => row.workspaceId);
}
