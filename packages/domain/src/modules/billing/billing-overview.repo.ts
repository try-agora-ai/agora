import { and, eq, like, or } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { creditGrant } from "./billing.schema.ts";
import { TRIAL_GRANT_KEY } from "./plan-transitions.ts";

/**
 * #1340: the ids of the grants a plan's cycle made: the cycle's own (`plan_cycle:`, ADR-0149), a paid upgrade's
 * (`plan_upgrade:`, ADR-0152) and, #1351, the Trial's (`trial_promotional`, ADR-0157), by their keys; never a top-up,
 * an adjustment or a promotion the operator granted.
 */
export async function selectPlanGrantIds(db: Db | Tx, scope: WorkspaceScope): Promise<Set<string>> {
  const rows = await db
    .select({ id: creditGrant.id })
    .from(creditGrant)
    .where(
      and(
        inWorkspace(creditGrant.workspaceId, scope),
        or(
          like(creditGrant.idempotencyKey, "plan_cycle:%"),
          like(creditGrant.idempotencyKey, "plan_upgrade:%"),
          eq(creditGrant.idempotencyKey, TRIAL_GRANT_KEY),
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
