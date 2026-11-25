import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { Email } from "../../ports/mailer.ts";
import { findWorkspace, listMemberRecords, sendEmail } from "../identity/index.ts";
import { canSeeUsage } from "../policy/index.ts";
import { type GrantView, listCreditGrants, readWorkspacePlan } from "./billing.repo.ts";
import { CREDIT_WARNING_THRESHOLDS, type CreditWarningThreshold } from "./billing.schema.ts";
import { selectPlanGrantIds } from "./billing-overview.repo.ts";
import { dangerouslyListWorkspacesWithBalanceMovedSince, insertCreditWarnings } from "./credit-warning.repo.ts";

// ADR-0160: a warning at 50, 80 and 100% of the cycle's pool, once per share and cycle, by email to whoever sees
// Usage (the Owners and the Managers), and a band in the web while the share stands.

/** The cycle's pool: what the plan's grants of the current cycle gave, and what of it was spent or is held. */
export type CyclePool = { grantedMillicredits: number; usedMillicredits: number };

/**
 * #1340: the pool is the grants the plan's cycle made, by their keys (`selectPlanGrantIds`), that expire with it; a
 * top-up or an adjustment is not part of it. A workspace without a cycle (the internal plan) has none.
 */
export function cyclePoolOf(grants: GrantView[], planGrantIds: Set<string>, cycleEndsAt: Date | null): CyclePool {
  const end = cycleEndsAt?.getTime();
  const pool =
    end === undefined ? [] : grants.filter((grant) => planGrantIds.has(grant.id) && grant.expiresAt?.getTime() === end);
  const granted = pool.reduce((sum, grant) => sum + grant.amountMillicredits, 0);
  const remaining = pool.reduce((sum, grant) => sum + grant.remainingMillicredits, 0);
  return { grantedMillicredits: granted, usedMillicredits: granted - remaining };
}

/** The highest share of the pool the use reached, or `null` below the first; in integers, so 50% is exact. */
function thresholdReached(pool: CyclePool): CreditWarningThreshold | null {
  if (pool.grantedMillicredits <= 0) return null;
  const reached = CREDIT_WARNING_THRESHOLDS.filter(
    (threshold) => pool.usedMillicredits * 100 >= pool.grantedMillicredits * threshold,
  );
  return reached.at(-1) ?? null;
}

type CycleFacts = { cycleStartedAt: Date; cycleEndsAt: Date; pool: CyclePool };

/** The workspace's cycle and its pool now, read in one snapshot; `null` without a plan of its own. */
export async function readCycle(db: Db, scope: WorkspaceScope, now: Date): Promise<CycleFacts | null> {
  return db.transaction(
    async (tx) => {
      const plan = await readWorkspacePlan(tx, scope);
      if (plan === null) return null;
      const grants = await listCreditGrants(tx, scope, { spendableAt: now });
      const planGrantIds = await selectPlanGrantIds(tx, scope);
      return {
        cycleStartedAt: plan.cycleStartedAt,
        cycleEndsAt: plan.cycleEndsAt,
        pool: cyclePoolOf(grants, planGrantIds, plan.cycleEndsAt),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * ADR-0160: the share of the cycle's pool the workspace reached now, for the band in the web. Whoever sees Usage (an
 * Owner or a Manager, ADR-0153: a share, never money); the others find nothing, as for a page that does not exist.
 */
export async function findCreditWarning(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
): Promise<Result<{ threshold: CreditWarningThreshold | null }, { code: "not_found" }>> {
  if (!canSeeUsage(auth)) return err({ code: "not_found" });
  const cycle = await readCycle(deps.db, auth, deps.clock.now());
  return ok({ threshold: cycle === null ? null : thresholdReached(cycle.pool) });
}

/**
 * ADR-0160: the sweep of the run worker. Each workspace whose balance moved in the last `movedWithinMs` is read within
 * its own scope; each share it reached in the cycle is written once, and a share written now is emailed to whoever
 * sees Usage: only the highest, so a workspace that jumps from 40% to 85% hears of 80%. An email that fails is not sent
 * again: the share stays written, and the band still shows it.
 */
export async function sendCreditWarnings(
  deps: Pick<Deps, "db" | "clock" | "logger" | "mailer">,
  input: { movedWithinMs: number },
): Promise<{ warned: number }> {
  const now = deps.clock.now();
  const workspaceIds = await dangerouslyListWorkspacesWithBalanceMovedSince(
    deps.db,
    new Date(now.getTime() - input.movedWithinMs),
  );
  let warned = 0;
  for (const workspaceId of workspaceIds) {
    if (await warnWorkspace(deps, { workspaceId }, now)) warned += 1;
  }
  return { warned };
}

async function warnWorkspace(
  deps: Pick<Deps, "db" | "logger" | "mailer">,
  scope: WorkspaceScope,
  now: Date,
): Promise<boolean> {
  const cycle = await readCycle(deps.db, scope, now);
  const top = cycle === null ? null : thresholdReached(cycle.pool);
  if (cycle === null || top === null) return false;
  const thresholds = CREDIT_WARNING_THRESHOLDS.filter((threshold) => threshold <= top);
  const fresh = await insertCreditWarnings(deps.db, scope, { cycleStartedAt: cycle.cycleStartedAt, thresholds, now });
  const threshold = fresh.at(-1);
  if (threshold === undefined) return false;

  const workspace = await findWorkspace(deps.db, scope, scope.workspaceId);
  const readers = (await listMemberRecords(deps.db, scope)).filter((member) =>
    canSeeUsage({ userId: member.userId, workspaceId: scope.workspaceId, role: member.role }),
  );
  let sent = 0;
  for (const reader of readers) {
    const email = warningEmail(reader.email, { workspaceName: workspace?.name ?? "Your workspace", threshold, cycle });
    if (await sendEmail(deps, email)) sent += 1;
  }
  // ADR-0014: ids and counts only. The source of the count of warnings by share.
  deps.logger.info("credit warning sent", {
    workspaceId: toPublicId("workspace", scope.workspaceId),
    threshold,
    recipientCount: readers.length,
    emailsSent: sent,
  });
  return true;
}

const credits = (millicredits: number) => Math.floor(millicredits / 1_000).toLocaleString("en-US");
const day = (at: Date) =>
  at.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function warningEmail(
  to: string,
  input: { workspaceName: string; threshold: CreditWarningThreshold; cycle: CycleFacts },
): Email {
  const { workspaceName, threshold, cycle } = input;
  const used = `${credits(cycle.pool.usedMillicredits)} of ${credits(cycle.pool.grantedMillicredits)} credits`;
  const ends = `This cycle ends on ${day(cycle.cycleEndsAt)}.`;
  const where = "An Owner sees the plan and the credits in Manage → Billing.";
  if (threshold === 100) {
    return {
      kind: "credit_warning",
      to,
      subject: `${workspaceName} has used all of this cycle's credits on Ágora`,
      text: [
        `${workspaceName} has used all of the credits of this cycle (${used}).`,
        "When no credits are left, agents don't start new requests.",
        ends,
        "",
        where,
      ].join("\n"),
    };
  }
  return {
    kind: "credit_warning",
    to,
    subject: `${workspaceName} has used ${threshold}% of this cycle's credits on Ágora`,
    text: [`${workspaceName} has used ${threshold}% of the credits of this cycle (${used}).`, ends, "", where].join(
      "\n",
    ),
  };
}
