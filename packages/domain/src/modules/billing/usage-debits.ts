import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { BillingPath } from "../../ports/agent-runtime.ts";
import { agentCapIn } from "./agent-credit-caps.ts";
import { findCreditEntries, listCreditGrants, readCreditBalance, readWorkspacePlan } from "./billing.repo.ts";
import {
  availableCreditsIn,
  debitUsageIn,
  refundCreditsIn,
  releaseCredits,
  releaseCreditsIn,
  reserveCreditsIn,
} from "./credit-ledger.ts";
import { insertUsageDebit, selectRunUsageDebits } from "./usage-debit.repo.ts";
import type { UsageDebitReason, UsageSource } from "./usage-event.schema.ts";
import { type RunCallUsage, runCallKey } from "./usage-events.ts";

// ADR-0151: each usage event of a Run with known usage becomes a debit in credits, once, keyed as the event is; with
// `BILLING_ENFORCEMENT=off`, or on the `internal` plan, it is only written to `usage_debit` (the shadow debit). With
// `on`, a Run is admitted only with a reservation, stops before a call when the credits are gone, and gives back its
// reservation at its end; a Run that failed because of the provider gets its debits back.

/**
 * #1332 (ADR-0151): the switch, and what a Run holds from its admission to its end. #1338: the multiplier of text uses
 * in force for the calls to the model outside a Run, 3 when left out (ADR-0145), and what counts each usage event
 * recorded by its source (the counter lives in the app, as the domain imports no telemetry).
 */
export type BillingEnforcement = {
  enforcement: "off" | "on";
  runReserveMillicredits: number;
  multiplier?: number | undefined;
  /** #1339 (ADR-0155): the multipliers of a call's minutes (ADR-0145), voice and meeting; 3 when left out. */
  multipliers?: { voice: number; meeting: number } | undefined;
  onUsageEvent?: ((source: UsageSource) => void) | undefined;
  /**
   * #1369 (ADR-0164): how many Runs of a workspace with a plan of its own work at once; the others wait queued. No
   * limit when left out.
   */
  workspaceMaxWorkingRuns?: number | undefined;
  /**
   * #1370 (ADR-0165): how long a call inside a Room keeps its agents with no one heard in it; 10 minutes when left out.
   */
  callIdleMs?: number | undefined;
};

type DebitDeps = Pick<Deps, "db" | "clock" | "logger" | "billing">;

/** 1 credit is US$ 0.01 (ADR-0146): 10,000 millionths of a dollar, so a millicredit is 10. */
const MICRO_USD_PER_MILLICREDIT = 10;

/**
 * The millicredits a use that cost `costMicroUsd` is billed, at `multiplier`: rounded up once, in integers (ADR-0146).
 * The multiplier has two decimals (`usage_event.multiplier`), so it is counted in hundredths.
 */
export function creditsOf(costMicroUsd: number, multiplier: number): number {
  const hundredths = Math.round(multiplier * 100);
  return Math.ceil((costMicroUsd * hundredths) / (MICRO_USD_PER_MILLICREDIT * 100));
}

/** The ledger's key of the reservation a Run holds (ADR-0151). */
const reservationKey = (runId: string) => `run_${runId}:reserve`;

/** Why the workspace's uses do not move its ledger now, or `null` when they do: the switch on, a plan of its own. */
export async function shadowReason(
  deps: Pick<Deps, "billing">,
  db: Db | Tx,
  scope: WorkspaceScope,
): Promise<UsageDebitReason | null> {
  return (await spendGate(deps, db, scope)).shadow;
}

/** #1370 (ADR-0165): whether billing is enforced on the workspace: the switch on and a plan of its own. */
export async function billingEnforcedOn(deps: Pick<Deps, "db" | "billing">, scope: WorkspaceScope): Promise<boolean> {
  return (await shadowReason(deps, deps.db, scope)) === null;
}

/**
 * Why the workspace's uses do not move its ledger (`shadow`, as `shadowReason`), and, when they do, whether its plan
 * is `held` (#1349, ADR-0152): with the switch on, a held plan starts nothing new that spends credits, whatever its
 * balance. The plan read once.
 */
async function spendGate(
  deps: Pick<Deps, "billing">,
  db: Db | Tx,
  scope: WorkspaceScope,
): Promise<{ shadow: UsageDebitReason; held: false } | { shadow: null; held: boolean; cycleStartedAt: Date }> {
  if (deps.billing?.enforcement !== "on") return { shadow: "enforcement_off", held: false };
  const plan = await readWorkspacePlan(db, scope);
  if (plan === null || plan.plan === "internal") return { shadow: "internal_plan", held: false };
  return { shadow: null, held: plan.status === "held", cycleStartedAt: plan.cycleStartedAt };
}

/**
 * #1369 (ADR-0164): how many Runs of the workspace may work at once, or `null` when nothing holds them: the switch
 * off, the `internal` plan, or no limit configured.
 */
export async function workingRunLimitOf(deps: Pick<Deps, "db" | "billing">, scope: WorkspaceScope) {
  const limit = deps.billing?.workspaceMaxWorkingRuns;
  if (limit === undefined || (await shadowReason(deps, deps.db, scope)) !== null) return null;
  return limit;
}

/**
 * #1349: why the workspace starts no new Run: out of credits, or a held plan (ADR-0152). #1369 (ADR-0164): a Run is
 * also refused when its agent reached a `hard` credit cap.
 */
export type WorkspaceRefusal = "credit_limit" | "plan_held";
export type RunRefusal = WorkspaceRefusal | "agent_cap";

/**
 * ADR-0151: debits one call of a Run, once, whoever writes its usage event (the attempt, or a reader of a dead worker's
 * heartbeat). A call by the subscription, or whose usage never arrived, costs no credits and says why; one in shadow is
 * written with its credits and moves nothing. `available`, the workspace's spendable credits after a debit that moved
 * the ledger, or `null`.
 */
export async function debitRunCall(
  deps: DebitDeps,
  scope: WorkspaceScope,
  input: RunCallUsage,
): Promise<{ available: number | null }> {
  const { usage } = input;
  return debitUsage(deps, scope, {
    usageKey: runCallKey(input.runId, input.attempt, input.call),
    runId: input.runId,
    multiplier: input.multiplier,
    usage: usage.known
      ? { known: true, costMicroUsd: usage.costMicroUsd, billingPath: usage.billingPath }
      : { known: false },
    log: { runId: toPublicId("run", input.runId), call: input.call },
  });
}

/**
 * ADR-0151, #1338: the debit of one usage event, by its key, by the same rule for a call of a Run and for one outside a
 * Run. `log`, the ids the log line names the use by (ADR-0014: ids only).
 */
export async function debitUsage(
  deps: DebitDeps,
  scope: WorkspaceScope,
  input: {
    usageKey: string;
    runId: string | null;
    multiplier: number;
    usage: { known: true; costMicroUsd: number; billingPath: BillingPath | undefined } | { known: false };
    log: Record<string, string | number>;
  },
): Promise<{ available: number | null }> {
  const { usage, usageKey } = input;
  const billable = usage.known && usage.billingPath !== "subscription";
  const amount = billable ? creditsOf(usage.costMicroUsd, input.multiplier) : 0;
  const now = deps.clock.now();
  // The decision and the ledger's movement commit together: a debit row says `applied` only with its entries written.
  // A call written again (after the switch changed, or by a reader of a dead worker's heartbeat) keeps the decision of
  // its first write, so its refund finds what was really taken.
  const { stored, available } = await deps.db.transaction(async (tx) => {
    let reason: UsageDebitReason | null = !usage.known
      ? "unknown_usage"
      : usage.billingPath === "subscription"
        ? "subscription"
        : await shadowReason(deps, tx, scope);
    // A plan set while the Run worked, before any grant: there is nothing to take the credits from.
    if (reason === null && amount > 0 && (await listCreditGrants(tx, scope)).length === 0) reason = "no_grant";
    const row = await insertUsageDebit(tx, scope, {
      id: uuidv7(now),
      kind: "debit",
      usageKey,
      runId: input.runId,
      amountMillicredits: amount,
      applied: reason === null,
      reason,
      createdAt: now,
    });
    if (!row.applied || row.amountMillicredits === 0) return { stored: row, available: null };
    const debited = await debitUsageIn(tx, deps, scope, {
      idempotencyKey: usageKey,
      amountMillicredits: row.amountMillicredits,
      actor: "system",
    });
    // Grants are never deleted, so a workspace that had one when the row was written still has it.
    if (!debited.ok) throw new Error(`A usage debit was refused: ${debited.error.code}`);
    return { stored: row, available: debited.value.available };
  });
  // ADR-0014: ids and amounts only. The source of the counter of debits by outcome.
  deps.logger.info("usage debit recorded", {
    ...input.log,
    applied: stored.applied,
    reason: stored.reason,
    amountMillicredits: stored.amountMillicredits,
  });
  return { available };
}

/**
 * #1338: whether the workspace may still spend on a call to the model outside a Run: always in shadow (the switch off,
 * the `internal` plan); otherwise only with spendable credits left, and, #1349 (ADR-0152), not on a held plan. Without
 * them, the memory, the judges and the notes pause, and an assist is refused.
 */
export async function hasModelCredits(deps: Pick<Deps, "db" | "billing">, scope: WorkspaceScope): Promise<boolean> {
  const gate = await spendGate(deps, deps.db, scope);
  if (gate.shadow !== null) return true;
  if (gate.held) return false;
  const balance = await readCreditBalance(deps.db, scope);
  return (balance?.availableMillicredits ?? 0) > 0;
}

/**
 * ADR-0151: the credits a working Run may still spend: the workspace's spendable balance and what the Run's own
 * reservation holds. `null` when running out stops nothing (the switch off, the `internal` plan).
 */
export async function runCreditsOf(
  deps: Pick<Deps, "db" | "billing">,
  scope: WorkspaceScope,
  input: { runId: string },
): Promise<{ available: number; held: number } | null> {
  if ((await shadowReason(deps, deps.db, scope)) !== null) return null;
  const balance = await readCreditBalance(deps.db, scope);
  return { available: balance?.availableMillicredits ?? 0, held: await heldBy(deps.db, scope, input.runId) };
}

/** What the Run's reservation still holds: its `reserve` rows, less a `release`. */
async function heldBy(db: Db | Tx, scope: WorkspaceScope, runId: string): Promise<number> {
  const key = reservationKey(runId);
  const reserved = await findCreditEntries(db, scope, "reserve", key);
  if (reserved.length === 0) return 0;
  if ((await findCreditEntries(db, scope, "release", key)).length > 0) return 0;
  return -reserved.reduce((sum, row) => sum + row.amountMillicredits, 0);
}

/**
 * ADR-0151: the admission of a new Run, in the transaction that writes it, under the Room's lock (the balance's comes
 * after, ADR-0146): it holds the Run's reservation, or answers why it is refused: out of credits, or, #1349 (ADR-0152),
 * a held plan, whatever its balance. A workspace in shadow is always admitted and holds nothing.
 */
export async function admitRunIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  scope: WorkspaceScope,
  input: { runId: string; agentId: string },
): Promise<RunRefusal | null> {
  const gate = await spendGate(deps, tx, scope);
  if (!deps.billing || gate.shadow !== null) return null;
  // #1349 (ADR-0152): a held plan refuses before the balance, which may still have credits.
  if (gate.held) return "plan_held";
  // #1369 (ADR-0164): the agent's own cap, before the workspace's balance is locked for the reservation.
  const capped = await agentCapIn(tx, deps, scope, { agentId: input.agentId, cycleStartedAt: gate.cycleStartedAt });
  if (capped === "refuse") return "agent_cap";
  const reserved = await reserveCreditsIn(tx, deps, scope, {
    idempotencyKey: reservationKey(input.runId),
    amountMillicredits: deps.billing.runReserveMillicredits,
    actor: "system",
  });
  if (reserved.ok) return null;
  if (reserved.error.code === "insufficient_credits") return "credit_limit";
  throw new Error(`A Run's reservation was refused: ${reserved.error.code}`);
}

/**
 * ADR-0151: a Run that never started gives its reservation back in the transaction that ends it (removed from its
 * queue, or by its Room's archive), under the Room's lock: the balance's comes after it. Nothing for a Run that held
 * none.
 */
export async function releaseRunIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: { runId: string },
): Promise<void> {
  const key = reservationKey(input.runId);
  if ((await findCreditEntries(tx, scope, "reserve", key)).length === 0) return;
  const released = await releaseCreditsIn(tx, deps, scope, { idempotencyKey: key, actor: "system" });
  if (!released.ok) throw new Error(`A Run's reservation could not be released: ${released.error.code}`);
}

/**
 * ADR-0151: why a Run asked for in the caller's transaction would be refused (#1349: a held plan, or too few credits for
 * its reservation), or `null`, holding the balance's lock until that transaction ends, after the Room's, so the Run it
 * asks for is admitted on them. Always `null` in shadow.
 */
export async function holdCreditsForRunIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  scope: WorkspaceScope,
): Promise<WorkspaceRefusal | null> {
  const gate = await spendGate(deps, tx, scope);
  if (!deps.billing || gate.shadow !== null) return null;
  if (gate.held) return "plan_held";
  // Expired first, as the reservation in this same transaction will: a grant past its expiry is no credit.
  // The caller reads the clock once for the transaction (`requireCredits`), so the reservation sees the same grants.
  return (await availableCreditsIn(tx, deps, scope)) >= deps.billing.runReserveMillicredits ? null : "credit_limit";
}

/**
 * #1411 (ADR-0171): why the welcome's Run would be refused at its admission (a held plan, the agent's `hard` cap, or too
 * few credits for its reservation), or `null`, decided as `admitRunIn` will decide it in the same transaction and
 * holding the balance's lock until it ends: a welcome that would be refused is not written, so the Room shows no line
 * of it. Always `null` in shadow.
 */
export async function holdCreditsForWelcomeIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  scope: WorkspaceScope,
  input: { agentId: string },
): Promise<RunRefusal | null> {
  const gate = await spendGate(deps, tx, scope);
  if (!deps.billing || gate.shadow !== null) return null;
  if (gate.held) return "plan_held";
  const capped = await agentCapIn(tx, deps, scope, { agentId: input.agentId, cycleStartedAt: gate.cycleStartedAt });
  if (capped === "refuse") return "agent_cap";
  return (await availableCreditsIn(tx, deps, scope)) >= deps.billing.runReserveMillicredits ? null : "credit_limit";
}

/**
 * ADR-0151: why a Run asked for now would be refused (#1349: a held plan, or too few credits), or `null`, read without
 * holding anything: a Routine's scheduled firing is skipped when it would be.
 */
export async function runRefusalNow(
  deps: Pick<Deps, "db" | "billing">,
  scope: WorkspaceScope,
): Promise<WorkspaceRefusal | null> {
  const gate = await spendGate(deps, deps.db, scope);
  if (!deps.billing || gate.shadow !== null) return null;
  if (gate.held) return "plan_held";
  const balance = await readCreditBalance(deps.db, scope);
  return (balance?.availableMillicredits ?? 0) >= deps.billing.runReserveMillicredits ? null : "credit_limit";
}

/**
 * ADR-0157: whether a Run asked for now would be admitted, for the Owner's Billing, read without writing: the balance
 * less what is left of the grants past their expiry, which the admission expires first (the sweep may not have run).
 * Always true in shadow.
 */
export async function coversNewRun(deps: Pick<Deps, "db" | "clock" | "billing">, scope: WorkspaceScope) {
  if (!deps.billing || (await shadowReason(deps, deps.db, scope)) !== null) return true;
  const [balance, due] = await Promise.all([
    readCreditBalance(deps.db, scope),
    listCreditGrants(deps.db, scope, { dueAt: deps.clock.now() }),
  ]);
  const expiring = due.reduce((sum, grant) => sum + Math.max(grant.remainingMillicredits, 0), 0);
  return (balance?.availableMillicredits ?? 0) - expiring >= deps.billing.runReserveMillicredits;
}

/**
 * ADR-0151: a Run ended. Its reservation goes back to the balance, once; a Run that failed because of the provider
 * (`refund`) gets back each debit it made, once, and its shadow debits are refunded in shadow too.
 */
export async function settleRunCredits(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  scope: WorkspaceScope,
  input: { runId: string; refund: boolean },
): Promise<void> {
  const key = reservationKey(input.runId);
  // A Run that held nothing (in shadow, or from before the switch) does not lock the balance at its end.
  if ((await findCreditEntries(deps.db, scope, "reserve", key)).length > 0) {
    const released = await releaseCredits(deps, scope, { idempotencyKey: key, actor: "system" });
    if (!released.ok && released.error.code !== "reservation_not_found") {
      throw new Error(`A Run's reservation could not be released: ${released.error.code}`);
    }
  }
  if (!input.refund) return;
  const rows = await selectRunUsageDebits(deps.db, scope, input.runId);
  const refunded = new Set(rows.filter((row) => row.kind === "refund").map((row) => row.usageKey));
  let count = 0;
  for (const { workspaceId: _workspace, ...row } of rows) {
    if (row.kind !== "debit" || refunded.has(row.usageKey)) continue;
    count += 1;
    // The refund row and the ledger's refund commit together, as the debit did.
    await deps.db.transaction(async (tx) => {
      const stored = await insertUsageDebit(tx, scope, {
        ...row,
        id: uuidv7(deps.clock.now()),
        kind: "refund",
        createdAt: deps.clock.now(),
      });
      if (!stored.applied || stored.amountMillicredits === 0) return;
      const back = await refundCreditsIn(tx, deps, scope, { idempotencyKey: row.usageKey, actor: "system" });
      // An applied debit row commits with its entries, so its debit is there.
      if (!back.ok) throw new Error(`A usage debit could not be refunded: ${back.error.code}`);
    });
  }
  // ADR-0014: ids and counts only.
  deps.logger.info("usage debits refunded", { runId: toPublicId("run", input.runId), refunded: count });
}

/** #1332: the debits and refunds of one Run of the workspace, as the domain reads them; none for a Run of another. */
export async function listRunUsageDebits(deps: Pick<Deps, "db">, scope: WorkspaceScope, input: { runId: string }) {
  const rows = await selectRunUsageDebits(deps.db, scope, input.runId);
  return rows.map(({ workspaceId: _workspace, id: _id, createdAt: _created, ...debit }) => debit);
}
