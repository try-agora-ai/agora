import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdWorkspaceRow } from "../identity/index.ts";
import {
  type BalanceRow,
  type EntryRow,
  findCreditEntries,
  insertCreditEntries,
  insertCreditGrant,
  listCreditGrants,
  lockCreditBalance,
  type NewEntry,
  writeCreditBalance,
} from "./billing.repo.ts";
import type { CreditEntryKind, CreditGrantKind } from "./billing.schema.ts";

// ADR-0146: every movement runs in one transaction that holds the workspace row (`FOR SHARE`) and locks its balance row
// (`FOR UPDATE`), writes the ledger rows and the projection, and only then commits. Nothing in the ledger is changed or
// deleted: a correction is another entry.

type LedgerDeps = Pick<Deps, "db" | "clock" | "logger">;

/** Among grants that expire together, the lower is spent first: promotional before paid (ADR-0146). */
const GRANT_PRIORITY: Record<CreditGrantKind, number> = {
  promotional: 10,
  plan_monthly: 20,
  top_up: 30,
  operator_adjustment: 40,
};

type Mover = { actor: string; reason?: string | undefined };

/**
 * ADR-0146: the largest movement and the largest balance, in millicredits. Below 2^53 every projection sum is exact in
 * a JavaScript number: a billion credits per movement, a trillion per workspace.
 */
const MAX_MOVEMENT_MILLICREDITS = 1_000_000_000_000;
const MAX_BALANCE_MILLICREDITS = 1_000_000_000_000_000;

/** How many ledger rows a movement wrote, by kind: what the callers count (ADR-0014: no workspace, no amount). */
export type CreditEntryCounts = Partial<Record<CreditEntryKind, number>>;

export type LedgerError =
  | { code: "workspace_not_found" }
  | { code: "invalid_amount" }
  | { code: "insufficient_credits"; availableMillicredits: number }
  | { code: "balance_limit_reached" }
  | { code: "idempotency_key_reused" };

type Scoped = { tx: Tx; scope: WorkspaceScope; now: Date; balance: BalanceRow; written: NewEntry[] };

/** Runs `move` under the ledger's locks and writes what it produced; `workspace_not_found` before any lock. */
async function inLedger<T, E extends { code: string }>(
  deps: LedgerDeps,
  scope: WorkspaceScope,
  move: (ledger: Scoped) => Promise<Result<T, E>>,
): Promise<Result<T & { entries: CreditEntryCounts }, E | { code: "workspace_not_found" }>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return err({ code: "workspace_not_found" as const });
    return moveIn(tx, scope, now, move);
  });
  if ("ok" in outcome) return outcome;
  logEntries(deps, scope, outcome.written);
  if (!outcome.result.ok) return outcome.result;
  return ok({ ...outcome.result.value, entries: countByKind(outcome.written) });
}

/** Locks the balance, expires what is due, runs `move` and writes what it produced, in the caller's transaction. */
async function moveIn<T, E extends { code: string }>(
  tx: Tx,
  scope: WorkspaceScope,
  now: Date,
  move: (ledger: Scoped) => Promise<Result<T, E>>,
): Promise<{ result: Result<T, E>; written: NewEntry[] }> {
  const ledger: Scoped = { tx, scope, now, balance: await lockCreditBalance(tx, scope, now), written: [] };
  await expireDue(ledger);
  const result = await move(ledger);
  // A refusal still keeps the expiry it found due: the ledger is right whatever the movement's outcome.
  await insertCreditEntries(tx, scope, ledger.written, now);
  await writeCreditBalance(tx, scope, ledger.balance, now);
  return { result, written: ledger.written };
}

function countByKind(entries: NewEntry[]): CreditEntryCounts {
  const counts: CreditEntryCounts = {};
  for (const entry of entries) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  return counts;
}

/** ADR-0014: ids, kinds and amounts only. The source of the counter of ledger entries by kind. */
function logEntries(deps: Pick<Deps, "logger">, scope: WorkspaceScope, entries: NewEntry[]) {
  const byKind = new Map<CreditEntryKind, { entries: number; amountMillicredits: number }>();
  for (const entry of entries) {
    const sum = byKind.get(entry.kind) ?? { entries: 0, amountMillicredits: 0 };
    byKind.set(entry.kind, {
      entries: sum.entries + 1,
      amountMillicredits: sum.amountMillicredits + entry.amountMillicredits,
    });
  }
  for (const [kind, sum] of byKind) {
    deps.logger.info("credit entries recorded", { workspaceId: scope.workspaceId, kind, ...sum });
  }
}

function record(ledger: Scoped, entry: NewEntry) {
  ledger.written.push(entry);
  ledger.balance.availableMillicredits += entry.amountMillicredits;
  if (entry.kind === "reserve" || entry.kind === "release") {
    ledger.balance.reservedMillicredits -= entry.amountMillicredits;
  }
}

/** A grant past its expiry loses what is left of it, before anything is spent (the sweep may not have run yet). */
async function expireDue(ledger: Scoped) {
  const due = await listCreditGrants(ledger.tx, ledger.scope, { dueAt: ledger.now });
  for (const grant of due) {
    if (grant.remainingMillicredits <= 0) continue;
    record(ledger, {
      grantId: grant.id,
      kind: "expire",
      amountMillicredits: -grant.remainingMillicredits,
      idempotencyKey: "expiry",
      actor: "system",
      reason: null,
    });
  }
}

/** Whether adding `amount` keeps the workspace's credits, available and reserved, within the exact range. */
const withinBalanceLimit = (ledger: Scoped, amount: number) =>
  ledger.balance.availableMillicredits + ledger.balance.reservedMillicredits + amount <= MAX_BALANCE_MILLICREDITS;

const isAmount = (amount: number) => Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_MOVEMENT_MILLICREDITS;

/**
 * Takes `amount` from the spendable grants, in the order of ADR-0146, writing one `kind` row per grant it touched.
 * Refused whole when the spendable credits do not cover it: the balance never goes below zero.
 */
async function take(
  ledger: Scoped,
  kind: "reserve" | "debit" | "adjust",
  key: string,
  amount: number,
  mover: Mover,
): Promise<Result<{ amountMillicredits: number }, LedgerError>> {
  if (ledger.balance.availableMillicredits < amount) {
    return err({ code: "insufficient_credits", availableMillicredits: ledger.balance.availableMillicredits });
  }
  const grants = await listCreditGrants(ledger.tx, ledger.scope, { spendableAt: ledger.now });
  let left = amount;
  for (const grant of grants) {
    if (left === 0) break;
    const piece = Math.min(left, grant.remainingMillicredits);
    if (piece <= 0) continue;
    record(ledger, {
      grantId: grant.id,
      kind,
      amountMillicredits: -piece,
      idempotencyKey: key,
      actor: mover.actor,
      reason: mover.reason ?? null,
    });
    left -= piece;
  }
  // The projection said it was there; the grants must agree, or the ledger and its projection diverged.
  if (left !== 0) throw new Error("credit grants do not cover the available balance");
  return ok({ amountMillicredits: amount });
}

/** Gives back to each grant what a movement took from it; what goes back to a grant already past expiry expires. */
function giveBack(ledger: Scoped, kind: "release" | "refund", key: string, taken: EntryRow[], mover: Mover) {
  for (const row of taken) {
    const amount = -row.amountMillicredits;
    record(ledger, {
      grantId: row.grantId,
      kind,
      amountMillicredits: amount,
      idempotencyKey: key,
      actor: mover.actor,
      reason: mover.reason ?? null,
    });
    if (row.expiresAt && row.expiresAt <= ledger.now) {
      record(ledger, {
        grantId: row.grantId,
        kind: "expire",
        amountMillicredits: -amount,
        idempotencyKey: `${kind}:${key}`,
        actor: "system",
        reason: null,
      });
    }
  }
}

const total = (rows: EntryRow[]) => rows.reduce((sum, row) => sum + row.amountMillicredits, 0);

/** A movement sent again: the same key returns what was written, a different amount under it is refused. */
async function replayed(
  ledger: Scoped,
  kind: CreditEntryKind,
  key: string,
  signedAmount: number,
): Promise<Result<{ amountMillicredits: number }, LedgerError> | null> {
  const existing = await findCreditEntries(ledger.tx, ledger.scope, kind, key);
  if (existing.length === 0) return null;
  if (total(existing) !== signedAmount) return err({ code: "idempotency_key_reused" });
  return ok({ amountMillicredits: Math.abs(signedAmount) });
}

export type GrantInput = {
  kind: CreditGrantKind;
  amountMillicredits: number;
  /** `null`: the grant never expires. */
  expiresAt: Date | null;
  /** The payment provider's id of the invoice or payment, or `operator`. */
  source: string;
  idempotencyKey: string;
} & Mover;

/** Adds a grant and its `grant` entry; the same key twice grants once. */
export async function grantCredits(deps: LedgerDeps, scope: WorkspaceScope, input: GrantInput) {
  return inLedger(deps, scope, (ledger) => grantIn(ledger, input, "grant"));
}

/**
 * ADR-0157: a grant inside the caller's transaction, which wrote the workspace's row in it (its creation): the row is
 * not held again. Logged before the caller's commit, as `reserveCreditsIn` is.
 */
export async function grantCreditsIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: GrantInput,
): Promise<Result<{ amountMillicredits: number; entries: CreditEntryCounts }, LedgerError>> {
  const outcome = await moveIn(tx, scope, deps.clock.now(), (ledger) => grantIn(ledger, input, "grant"));
  logEntries(deps, scope, outcome.written);
  if (!outcome.result.ok) return outcome.result;
  return ok({ ...outcome.result.value, entries: countByKind(outcome.written) });
}

async function grantIn(
  ledger: Scoped,
  input: GrantInput,
  entryKind: "grant" | "adjust",
): Promise<Result<{ amountMillicredits: number }, LedgerError>> {
  if (!isAmount(input.amountMillicredits)) return err({ code: "invalid_amount" });
  if (!withinBalanceLimit(ledger, input.amountMillicredits)) return err({ code: "balance_limit_reached" });
  const grant = await insertCreditGrant(
    ledger.tx,
    ledger.scope,
    {
      kind: input.kind,
      amountMillicredits: input.amountMillicredits,
      expiresAt: input.expiresAt,
      priority: GRANT_PRIORITY[input.kind],
      source: input.source,
      grantedBy: input.actor,
      idempotencyKey: input.idempotencyKey,
    },
    ledger.now,
  );
  if (!grant) {
    const again = await replayed(ledger, entryKind, input.idempotencyKey, input.amountMillicredits);
    return again ?? err({ code: "idempotency_key_reused" });
  }
  record(ledger, {
    grantId: grant.id,
    kind: entryKind,
    amountMillicredits: input.amountMillicredits,
    idempotencyKey: input.idempotencyKey,
    actor: input.actor,
    reason: input.reason ?? null,
  });
  return ok({ amountMillicredits: input.amountMillicredits });
}

type SpendInput = { idempotencyKey: string; amountMillicredits: number } & Mover;

/** Debits used credits; the same key twice debits once (ADR-0146). */
export async function debitCredits(deps: LedgerDeps, scope: WorkspaceScope, input: SpendInput) {
  return inLedger(deps, scope, (ledger) => spendIn(ledger, "debit", input));
}

/** Holds credits for work about to run (ADR-0146); released by its key with `releaseCredits`. */
export async function reserveCredits(deps: LedgerDeps, scope: WorkspaceScope, input: SpendInput) {
  return inLedger(deps, scope, (ledger) => spendIn(ledger, "reserve", input));
}

async function spendIn(ledger: Scoped, kind: "reserve" | "debit", input: SpendInput) {
  if (!isAmount(input.amountMillicredits)) return err({ code: "invalid_amount" as const });
  const again = await replayed(ledger, kind, input.idempotencyKey, -input.amountMillicredits);
  return again ?? take(ledger, kind, input.idempotencyKey, input.amountMillicredits, input);
}

/**
 * ADR-0151: holds credits for a Run inside the transaction that admits it, which already holds the Room's lock: the
 * balance's lock comes after it (ADR-0146). The workspace's row is not held again: the Room locked in it proves it.
 */
export async function reserveCreditsIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: SpendInput,
): Promise<Result<{ amountMillicredits: number }, LedgerError>> {
  const outcome = await moveIn(tx, scope, deps.clock.now(), (ledger) => spendIn(ledger, "reserve", input));
  // Logged before the caller's commit: a rollback after it leaves a line for entries that never landed.
  logEntries(deps, scope, outcome.written);
  return outcome.result;
}

/**
 * ADR-0151: debits a use whose cost is already spent, never refused for the balance, inside the caller's transaction,
 * which writes the use's debit row with it: what the spendable grants do not cover is taken from the last of them (or,
 * with none spendable, the last grant), whose rest goes below zero, so the balance does too. The check before each call
 * to the model keeps that to one call per Run at work. The same key twice debits once. `available`, the balance's
 * spendable credits after it. The caller holds no Room: only the balance's lock is taken.
 */
export async function debitUsageIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: SpendInput,
): Promise<Result<{ amountMillicredits: number; available: number }, LedgerError | { code: "no_grant" }>> {
  const outcome = await moveIn(
    tx,
    scope,
    deps.clock.now(),
    async (
      ledger,
    ): Promise<Result<{ amountMillicredits: number; available: number }, LedgerError | { code: "no_grant" }>> => {
      if (!isAmount(input.amountMillicredits)) return err({ code: "invalid_amount" as const });
      const again = await replayed(ledger, "debit", input.idempotencyKey, -input.amountMillicredits);
      if (again) return again.ok ? ok({ ...again.value, available: ledger.balance.availableMillicredits }) : again;
      const grants = await listCreditGrants(ledger.tx, ledger.scope, { spendableAt: ledger.now });
      const overdrawn = grants.at(-1) ?? (await listCreditGrants(ledger.tx, ledger.scope)).at(-1);
      if (!overdrawn) return err({ code: "no_grant" as const });
      const pieces = new Map<string, number>();
      let left = input.amountMillicredits;
      for (const grant of grants) {
        const piece = Math.min(left, grant.remainingMillicredits);
        if (piece <= 0) continue;
        pieces.set(grant.id, piece);
        left -= piece;
      }
      // One row per grant (the ledger's unique key): the rest joins what the last grant already gives.
      if (left > 0) pieces.set(overdrawn.id, (pieces.get(overdrawn.id) ?? 0) + left);
      for (const [grantId, piece] of pieces) {
        record(ledger, {
          grantId,
          kind: "debit",
          amountMillicredits: -piece,
          idempotencyKey: input.idempotencyKey,
          actor: input.actor,
          reason: input.reason ?? null,
        });
      }
      return ok({ amountMillicredits: input.amountMillicredits, available: ledger.balance.availableMillicredits });
    },
  );
  // Logged before the caller's commit, as `reserveCreditsIn`.
  logEntries(deps, scope, outcome.written);
  return outcome.result;
}

/** ADR-0151: `refundCredits` inside the caller's transaction, which writes the use's refund row with it. */
export async function refundCreditsIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: { idempotencyKey: string } & Mover,
) {
  const outcome = await moveIn(tx, scope, deps.clock.now(), (ledger) => giveBackIn(ledger, "debit", "refund", input));
  logEntries(deps, scope, outcome.written);
  return outcome.result;
}

/**
 * ADR-0151: the workspace's spendable credits inside the caller's transaction, under the balance's lock until it ends,
 * after expiring what is due: the figure a reservation in that same transaction, at the same instant, would see.
 */
export async function availableCreditsIn(tx: Tx, deps: Pick<Deps, "clock" | "logger">, scope: WorkspaceScope) {
  const outcome = await moveIn(tx, scope, deps.clock.now(), async (ledger) => ok(ledger.balance.availableMillicredits));
  logEntries(deps, scope, outcome.written);
  if (!outcome.result.ok) throw new Error("Reading the balance cannot be refused");
  return outcome.result.value;
}

type GiveBackError = { code: "reservation_not_found" } | { code: "debit_not_found" };

/** Gives back what the reservation `idempotencyKey` still holds; a second release changes nothing. */
export async function releaseCredits(
  deps: LedgerDeps,
  scope: WorkspaceScope,
  input: { idempotencyKey: string } & Mover,
) {
  return inLedger(deps, scope, (ledger) => giveBackIn(ledger, "reserve", "release", input));
}

/**
 * ADR-0151: `releaseCredits` inside the caller's transaction, which holds the Room's lock: a Run removed from its queue
 * gives its reservation back with its removal.
 */
export async function releaseCreditsIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  scope: WorkspaceScope,
  input: { idempotencyKey: string } & Mover,
) {
  const outcome = await moveIn(tx, scope, deps.clock.now(), (ledger) =>
    giveBackIn(ledger, "reserve", "release", input),
  );
  // Logged before the caller's commit, as `reserveCreditsIn`.
  logEntries(deps, scope, outcome.written);
  return outcome.result;
}

/** Gives back the whole debit `idempotencyKey`, as a `refund`; a second refund changes nothing. */
export async function refundCredits(
  deps: LedgerDeps,
  scope: WorkspaceScope,
  input: { idempotencyKey: string } & Mover,
) {
  return inLedger(deps, scope, (ledger) => giveBackIn(ledger, "debit", "refund", input));
}

async function giveBackIn(
  ledger: Scoped,
  from: "reserve" | "debit",
  kind: "release" | "refund",
  input: { idempotencyKey: string } & Mover,
): Promise<Result<{ amountMillicredits: number }, GiveBackError | { code: "balance_limit_reached" }>> {
  const taken = await findCreditEntries(ledger.tx, ledger.scope, from, input.idempotencyKey);
  if (taken.length === 0) return err({ code: from === "reserve" ? "reservation_not_found" : "debit_not_found" });
  const amount = -total(taken);
  const given = await findCreditEntries(ledger.tx, ledger.scope, kind, input.idempotencyKey);
  if (given.length > 0) return ok({ amountMillicredits: amount });
  // A release moves credits from reserved to available; a refund adds them back, so it keeps to the balance's limit.
  if (kind === "refund" && !withinBalanceLimit(ledger, amount)) return err({ code: "balance_limit_reached" });
  giveBack(ledger, kind, input.idempotencyKey, taken, input);
  return ok({ amountMillicredits: amount });
}

/**
 * The operator's correction (ADR-0146): a positive amount is a new `operator_adjustment` grant that never expires; a
 * negative one is taken from the grants like a debit. Both write `adjust` entries, with the reason.
 */
export async function adjustCredits(
  deps: LedgerDeps,
  scope: WorkspaceScope,
  input: { idempotencyKey: string; amountMillicredits: number; actor: string; reason: string },
) {
  return inLedger(deps, scope, async (ledger) => {
    const amount = Math.abs(input.amountMillicredits);
    if (!isAmount(amount)) return err({ code: "invalid_amount" as const });
    // The key is checked with its sign before anything is written: +100 and then -100 under one key is not a resend.
    const again = await replayed(ledger, "adjust", input.idempotencyKey, input.amountMillicredits);
    if (again) return again.ok ? ok({ amountMillicredits: input.amountMillicredits }) : again;
    if (input.amountMillicredits > 0) {
      return grantIn(ledger, { ...input, kind: "operator_adjustment", expiresAt: null, source: "operator" }, "adjust");
    }
    const taken = await take(ledger, "adjust", input.idempotencyKey, amount, input);
    return taken.ok ? ok({ amountMillicredits: input.amountMillicredits }) : taken;
  });
}

/** Expires what is left of the workspace's grants past their expiry (ADR-0146); the sweep calls it per workspace. */
export async function expireCredits(deps: LedgerDeps, scope: WorkspaceScope) {
  return inLedger(deps, scope, async (ledger) =>
    ok({ expiredMillicredits: ledger.written.reduce((sum, entry) => sum - entry.amountMillicredits, 0) }),
  );
}
