import type { CreditGrantKind } from "./billing.schema.ts";
import { PLAN_CATALOG, type PlanId, type PlanStatus } from "./plan-catalog.ts";

// ADR-0152: the one place a workspace's plan changes, whoever tells it (the operator, the payment provider, the grace
// sweep). It reads only the plan as it stands and the fact, so each transition is decided without the provider and
// without the database; `applyPlanFact` locks the row, writes what this decides and grants through the ledger.

export type PlanState = {
  plan: PlanId;
  status: PlanStatus;
  cycleStartedAt: Date;
  cycleEndsAt: Date;
  /** When the first payment that failed made the plan past due; `null` unless it is `past_due` or `held`. */
  pastDueSince: Date | null;
};

/** What happened, each with `at`, the moment it is decided on. */
export type PlanFact =
  /** The operator set the plan (`ops:plan set`, ADR-0149). */
  | { kind: "operator_set"; plan: PlanId; at: Date }
  /** A subscription invoice for a period of the plan was paid: the first one, a renewal, or one late. */
  | { kind: "cycle_paid"; plan: PlanId; periodStart: Date; periodEnd: Date; invoiceId?: string; at: Date }
  /** The proration of an upgrade was paid: the plan changes at `changedAt`, within the cycle it falls in. */
  | { kind: "plan_change_paid"; plan: PlanId; changedAt: Date; invoiceId?: string; at: Date }
  /** A subscription invoice for the period starting at `periodStart` failed to be paid, and is still unpaid. */
  | { kind: "payment_failed"; periodStart: Date; at: Date }
  /** The grace sweep: a plan past due for `graceMs` or longer is held. */
  | { kind: "grace_over"; graceMs: number; at: Date }
  /** The subscription ended at `endedAt`, at the end of its paid period or when canceled at once. */
  | { kind: "subscription_ended"; endedAt: Date; at: Date };

/** A grant to make through the ledger, once by its key (ADR-0146), expiring with the cycle. */
export type PlanGrant = {
  plan: PlanId;
  kind: Extract<CreditGrantKind, "plan_monthly" | "promotional">;
  idempotencyKey: string;
  millicredits: number;
  expiresAt: Date;
};

export type PlanTransition = {
  /** The plan as it is to be written; `null` when it does not change. */
  next: PlanState | null;
  /** The fact belongs to a cycle the workspace has not opened yet: the provider is to tell it again later. */
  tooEarly: boolean;
  grant: PlanGrant | null;
};

const MILLICREDITS_PER_CREDIT = 1_000;
const PAID_STATUSES: readonly PlanStatus[] = ["active", "past_due", "held"];

/** The key of a plan's cycle grant, whoever started the cycle: the operator or a paid invoice (ADR-0149, ADR-0150). */
const cycleKey = (plan: PlanId, start: Date) => `plan_cycle:${plan}:${start.toISOString()}`;

const unchanged: PlanTransition = { next: null, tooEarly: false, grant: null };

/** The cycle's grant of `plan` from `start` to `end`; none when the plan grants nothing or the cycle is over. */
function cycleGrant(plan: PlanId, start: Date, end: Date, at: Date): PlanGrant | null {
  const terms = PLAN_CATALOG[plan].cycleGrant;
  // A period already over grants nothing: its credits would expire as they enter.
  if (!terms || end <= at) return null;
  return {
    plan,
    kind: terms.kind,
    idempotencyKey: cycleKey(plan, start),
    millicredits: terms.credits * MILLICREDITS_PER_CREDIT,
    expiresAt: end,
  };
}

const creditsOf = (plan: PlanId) => PLAN_CATALOG[plan].cycleGrant?.credits ?? 0;

export function nextPlanState(state: PlanState | null, fact: PlanFact): PlanTransition {
  switch (fact.kind) {
    case "operator_set": {
      const terms = PLAN_CATALOG[fact.plan];
      const sameCycle = state !== null && state.plan === fact.plan && state.cycleEndsAt > fact.at;
      const next: PlanState = sameCycle
        ? { ...state, status: terms.startsAs, pastDueSince: null }
        : {
            plan: fact.plan,
            status: terms.startsAs,
            cycleStartedAt: fact.at,
            cycleEndsAt: terms.cycleEnd(fact.at),
            pastDueSince: null,
          };
      const grant = cycleGrant(next.plan, next.cycleStartedAt, next.cycleEndsAt, fact.at);
      // The same plan within its cycle changes nothing, unless it lifts a hold, a delay or a cancellation.
      return { next: sameCycle && state.status === terms.startsAs ? null : next, tooEarly: false, grant };
    }
    case "cycle_paid": {
      const grant = cycleGrant(fact.plan, fact.periodStart, fact.periodEnd, fact.at);
      // An invoice whose period starts no later than the current cycle's, repeated or older and late, does not move
      // the plan; its credits are still granted once while its period lasts (ADR-0150).
      if (state !== null && state.cycleStartedAt >= fact.periodStart) return { next: null, tooEarly: false, grant };
      const next: PlanState = {
        plan: fact.plan,
        status: "active",
        cycleStartedAt: fact.periodStart,
        cycleEndsAt: fact.periodEnd,
        pastDueSince: null,
      };
      return { next, tooEarly: false, grant };
    }
    case "plan_change_paid": {
      // The proration of a cycle the workspace has not reached waits for that cycle's renewal to arrive first.
      if (state === null || fact.changedAt >= state.cycleEndsAt) return { ...unchanged, tooEarly: true };
      if (fact.changedAt < state.cycleStartedAt || state.plan === fact.plan || state.status === "canceled") {
        return unchanged;
      }
      const next: PlanState = { ...state, plan: fact.plan };
      const terms = PLAN_CATALOG[fact.plan].cycleGrant;
      const more = creditsOf(fact.plan) - creditsOf(state.plan);
      if (!terms || more <= 0 || state.cycleEndsAt <= fact.at) return { next, tooEarly: false, grant: null };
      const cycleMs = state.cycleEndsAt.getTime() - state.cycleStartedAt.getTime();
      const leftMs = state.cycleEndsAt.getTime() - fact.changedAt.getTime();
      return {
        next,
        tooEarly: false,
        grant: {
          plan: fact.plan,
          kind: terms.kind,
          // One upgrade between two plans per cycle; the cycle's own grant keeps its key.
          idempotencyKey: `plan_upgrade:${state.plan}:${fact.plan}:${state.cycleStartedAt.toISOString()}`,
          millicredits: Math.floor((more * MILLICREDITS_PER_CREDIT * leftMs) / cycleMs),
          expiresAt: state.cycleEndsAt,
        },
      };
    }
    case "payment_failed": {
      // Only the current cycle's renewal or a later one; a repeated failure keeps the first one's date.
      if (state === null || state.status !== "active" || fact.periodStart < state.cycleStartedAt) return unchanged;
      return { next: { ...state, status: "past_due", pastDueSince: fact.at }, tooEarly: false, grant: null };
    }
    case "grace_over": {
      if (state?.status !== "past_due" || state.pastDueSince === null) return unchanged;
      if (fact.at.getTime() - state.pastDueSince.getTime() < fact.graceMs) return unchanged;
      return { next: { ...state, status: "held" }, tooEarly: false, grant: null };
    }
    case "subscription_ended": {
      // The late end of an older subscription, before the current cycle, does not cancel what a newer one started.
      if (state === null || !PAID_STATUSES.includes(state.status) || fact.endedAt <= state.cycleStartedAt) {
        return unchanged;
      }
      return { next: { ...state, status: "canceled", pastDueSince: null }, tooEarly: false, grant: null };
    }
    default:
      return assertNever(fact);
  }
}

function assertNever(value: never): never {
  throw new Error(`unhandled plan fact: ${JSON.stringify(value)}`);
}
