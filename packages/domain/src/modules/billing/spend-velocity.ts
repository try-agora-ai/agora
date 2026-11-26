import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { Email } from "../../ports/mailer.ts";
import { findWorkspace, listMemberRecords, sendEmail } from "../identity/index.ts";
import { canManageBilling, canSeeBilling, spendVelocityReached } from "../policy/index.ts";
import { dangerouslyListWorkspacesWithBalanceMovedSince } from "./credit-warning.repo.ts";
import { readCycle } from "./credit-warnings.ts";
import {
  findLastSpendRelease,
  findOpenSpendPause,
  insertSpendPause,
  lockSpendPause,
  markSpendPauseReleased,
  sumWorkspaceSpendSince,
} from "./spend-pause.repo.ts";
import { shadowReason } from "./usage-debits.ts";

// #1370 (ADR-0165): the spend-velocity detector. A workspace that spent `poolPercent` of its cycle's pool within an hour
// has its Routines' automatic firings paused, once, its Owners emailed, until an Owner releases them. Only with the
// switch on and a plan of its own, as every refusal of ADR-0151.

/** The window the detector reads the spend in. */
const VELOCITY_WINDOW_MS = 60 * 60_000;
const MILLICREDITS_PER_CREDIT = 1_000;

type SweepDeps = Pick<Deps, "db" | "clock" | "logger" | "mailer" | "billing">;

/**
 * ADR-0165: the sweep of the run worker. Each workspace whose balance moved in the hour is read within its own scope:
 * its spend since the hour began, or since an Owner's last release if later, against the cycle's pool. The first sweep
 * that opens the pause emails the Owners; the others find it open.
 */
export async function pauseFastSpenders(deps: SweepDeps, input: { poolPercent: number }): Promise<{ paused: number }> {
  if (deps.billing?.enforcement !== "on") return { paused: 0 };
  const now = deps.clock.now();
  const hourAgo = new Date(now.getTime() - VELOCITY_WINDOW_MS);
  const workspaceIds = await dangerouslyListWorkspacesWithBalanceMovedSince(deps.db, hourAgo);
  let paused = 0;
  for (const workspaceId of workspaceIds) {
    if (await pauseIfFast(deps, { workspaceId }, { now, hourAgo, poolPercent: input.poolPercent })) paused += 1;
  }
  return { paused };
}

async function pauseIfFast(
  deps: SweepDeps,
  scope: WorkspaceScope,
  input: { now: Date; hourAgo: Date; poolPercent: number },
): Promise<boolean> {
  if ((await shadowReason(deps, deps.db, scope)) !== null) return false;
  const cycle = await readCycle(deps.db, scope, input.now);
  if (cycle === null) return false;
  const pool = cycle.pool.grantedMillicredits;
  const decided = await deps.db.transaction(async (tx) => {
    // Under the workspace's pause lock, which a release takes too: the release this sweep reads is the last one.
    await lockSpendPause(tx, scope);
    const released = await findLastSpendRelease(tx, scope);
    const since = released !== null && released > input.hourAgo ? released : input.hourAgo;
    const spent = await sumWorkspaceSpendSince(tx, scope, since);
    if (!spendVelocityReached({ spentMillicredits: spent, poolMillicredits: pool, poolPercent: input.poolPercent })) {
      return null;
    }
    const opened = await insertSpendPause(tx, scope, {
      id: uuidv7(input.now),
      spentMillicredits: spent,
      poolMillicredits: pool,
      at: input.now,
    });
    return opened ? { spent } : null;
  });
  if (decided === null) return false;
  const { spent } = decided;

  const workspace = await findWorkspace(deps.db, scope, scope.workspaceId);
  const owners = (await listMemberRecords(deps.db, scope)).filter((member) => canManageBilling({ role: member.role }));
  let sent = 0;
  for (const owner of owners) {
    const email = pausedEmail(owner.email, { workspaceName: workspace?.name ?? "Your workspace", spent, pool });
    if (await sendEmail(deps, email)) sent += 1;
  }
  // ADR-0014: ids and numbers only. The source of the count of pauses by reason.
  deps.logger.info("routines paused", {
    workspaceId: toPublicId("workspace", scope.workspaceId),
    reason: "spend_velocity",
    spentMillicredits: spent,
    poolMillicredits: pool,
    recipientCount: owners.length,
    emailsSent: sent,
  });
  return true;
}

const credits = (millicredits: number) => Math.floor(millicredits / MILLICREDITS_PER_CREDIT).toLocaleString("en-US");

function pausedEmail(to: string, input: { workspaceName: string; spent: number; pool: number }): Email {
  const share = Math.floor((input.spent * 100) / input.pool);
  return {
    kind: "spend_pause",
    to,
    subject: `${input.workspaceName}'s Routines are paused: credits are being spent fast on Ágora`,
    text: [
      `${input.workspaceName} spent ${credits(input.spent)} credits in the last hour: ${share}% of this cycle's ${credits(input.pool)}.`,
      "To keep a loop from spending the rest, its Routines don't fire on their own until an Owner resumes them.",
      "Messages, calls and Run now still work.",
      "",
      "An Owner resumes the Routines in Manage → Billing.",
    ].join("\n"),
  };
}

/**
 * ADR-0165: whether the workspace's Routines must not fire on their own now: a pause is open, with the switch on and a
 * plan of its own. A pause left open when the switch went off holds nothing.
 */
export async function routinesPausedForSpend(
  deps: Pick<Deps, "db" | "billing">,
  scope: WorkspaceScope,
): Promise<boolean> {
  if ((await shadowReason(deps, deps.db, scope)) !== null) return false;
  return (await findOpenSpendPause(deps.db, scope)) !== null;
}

/** The open pause as Billing shows it: when, and what was spent of the pool, in credits. */
export type SpendPauseView = { pausedAt: Date; spentCredits: number; poolCredits: number };

/**
 * ADR-0165: the workspace's open pause, for an Owner or a Manager (`canSeeBilling`, #1378); anyone else gets
 * `not_found`, a 404. Null with none, or when it holds nothing (the switch off, the internal plan).
 */
export async function findSpendPause(
  deps: Pick<Deps, "db" | "billing">,
  auth: AuthContext,
): Promise<Result<SpendPauseView | null, { code: "not_found" }>> {
  if (!canSeeBilling(auth)) return err({ code: "not_found" });
  if (!(await routinesPausedForSpend(deps, auth))) return ok(null);
  const open = await findOpenSpendPause(deps.db, auth);
  if (open === null) return ok(null);
  return ok({
    pausedAt: open.createdAt,
    spentCredits: Math.floor(open.spentMillicredits / MILLICREDITS_PER_CREDIT),
    poolCredits: Math.floor(open.poolMillicredits / MILLICREDITS_PER_CREDIT),
  });
}

/**
 * ADR-0165: an Owner (`canManageBilling`) resumes the Routines with one click; anyone else, a Manager included
 * (#1378), gets `not_found`, a 404.
 * `released` is false when nothing was paused, so a second click changes nothing.
 */
export async function releaseSpendPause(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
): Promise<Result<{ released: boolean }, { code: "not_found" }>> {
  if (!canManageBilling(auth)) return err({ code: "not_found" });
  const released = await deps.db.transaction(async (tx) => {
    await lockSpendPause(tx, auth);
    return markSpendPauseReleased(tx, auth, { userId: auth.userId, at: deps.clock.now() });
  });
  // ADR-0014: ids only.
  if (released) {
    deps.logger.info("routines resumed", {
      workspaceId: toPublicId("workspace", auth.workspaceId),
      userId: toPublicId("user", auth.userId),
      reason: "spend_velocity",
    });
  }
  return ok({ released });
}
