import { and, asc, eq } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { usageDebit } from "./usage-event.schema.ts";

export type UsageDebitRow = typeof usageDebit.$inferSelect;

/** Inserts the debit or refund unless the workspace has it for this use already (ADR-0151); the unique index decides. */
export async function insertUsageDebit(db: Db, scope: WorkspaceScope, row: Omit<UsageDebitRow, "workspaceId">) {
  await db
    .insert(usageDebit)
    .values({ ...row, workspaceId: scope.workspaceId })
    .onConflictDoNothing({ target: [usageDebit.workspaceId, usageDebit.kind, usageDebit.usageKey] });
}

/** The debits of one Run of the workspace, then its refunds, each by the use's key. */
export async function selectRunUsageDebits(db: Db, scope: WorkspaceScope, runId: string): Promise<UsageDebitRow[]> {
  return db
    .select()
    .from(usageDebit)
    .where(and(inWorkspace(usageDebit.workspaceId, scope), eq(usageDebit.runId, runId)))
    .orderBy(asc(usageDebit.kind), asc(usageDebit.usageKey));
}
