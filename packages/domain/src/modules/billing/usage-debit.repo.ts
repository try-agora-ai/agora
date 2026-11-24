import { and, asc, eq } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { usageDebit } from "./usage-event.schema.ts";

export type UsageDebitRow = typeof usageDebit.$inferSelect;

/**
 * Inserts the debit or refund unless the workspace has it for this use already (ADR-0151), and answers the row stored:
 * this one, or the first one written, whose decision stands. The unique index decides.
 */
export async function insertUsageDebit(
  db: Db | Tx,
  scope: WorkspaceScope,
  row: Omit<UsageDebitRow, "workspaceId">,
): Promise<UsageDebitRow> {
  const [inserted] = await db
    .insert(usageDebit)
    .values({ ...row, workspaceId: scope.workspaceId })
    .onConflictDoNothing({ target: [usageDebit.workspaceId, usageDebit.kind, usageDebit.usageKey] })
    .returning();
  if (inserted) return inserted;
  const [stored] = await db
    .select()
    .from(usageDebit)
    .where(
      and(
        inWorkspace(usageDebit.workspaceId, scope),
        eq(usageDebit.kind, row.kind),
        eq(usageDebit.usageKey, row.usageKey),
      ),
    );
  if (!stored) throw new Error("A usage debit conflicted with none");
  return stored;
}

/** The debits of one Run of the workspace, then its refunds, each by the use's key. */
export async function selectRunUsageDebits(db: Db, scope: WorkspaceScope, runId: string): Promise<UsageDebitRow[]> {
  return db
    .select()
    .from(usageDebit)
    .where(and(inWorkspace(usageDebit.workspaceId, scope), eq(usageDebit.runId, runId)))
    .orderBy(asc(usageDebit.kind), asc(usageDebit.usageKey));
}
