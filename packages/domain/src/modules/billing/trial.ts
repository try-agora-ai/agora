import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { insertPlanChange, insertWorkspacePlan } from "./billing.repo.ts";
import { type CreditEntryCounts, grantCreditsIn } from "./credit-ledger.ts";
import { nextPlanState } from "./plan-transitions.ts";
import type { PlanStatusChange } from "./workspace-plan.ts";

// #1352 (ADR-0157): a workspace created on the web starts on the Trial in the transaction that creates it, with the
// plan's row, its history and the promotional grant: it never exists without them. The grant's key is the workspace's
// one trial key (`nextPlanState`), so no later Trial grants it again.

export type TrialStarted = { statusChange: PlanStatusChange | null; entries: CreditEntryCounts };

/** Starts the Trial of the workspace `scope`, created in `tx`; a workspace that already has a plan keeps it. */
export async function startTrialIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
): Promise<TrialStarted> {
  const now = deps.clock.now();
  const { next, grant } = nextPlanState(null, { kind: "trial_started", at: now });
  // The workspace was created in this transaction, so nothing else can have written its plan: a refusal is a bug.
  if (next === null || !(await insertWorkspacePlan(tx, scope, next, now))) {
    throw new Error("a new workspace already had a plan");
  }
  const { pastDueSince: _, planChangedAt: __, ...history } = next;
  await insertPlanChange(tx, scope, { ...history, previousPlan: null, changedBy: "system", changedAt: now });
  // ADR-0014: ids, plan names and who changed it by kind, as `applyPlanFact` logs it.
  deps.logger.info("workspace plan changed", {
    workspaceId: toPublicId("workspace", scope.workspaceId),
    previousPlan: null,
    plan: next.plan,
    previousStatus: null,
    status: next.status,
    source: "system",
  });
  const statusChange = { from: null, to: next.status };
  if (grant === null) return { statusChange, entries: {} };
  const granted = await grantCreditsIn(tx, deps, scope, {
    kind: grant.kind,
    amountMillicredits: grant.millicredits,
    expiresAt: grant.expiresAt,
    source: "plan",
    actor: "system",
    idempotencyKey: grant.idempotencyKey,
  });
  if (!granted.ok) throw new Error(`the trial's grant was refused: ${granted.error.code}`);
  return { statusChange, entries: granted.value.entries };
}
