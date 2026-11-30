import { z } from "zod";
import { AgentId } from "./ids.ts";

// ADR-0150: an Owner buys a paid plan on the payment provider's hosted checkout; the card never passes through the
// Agora. Without a payment provider configured, these routes answer 404.

/** The plans sold by checkout: the catalog's plans with a monthly price (ADR-0149). */
const PaidPlanName = z.enum(["starter", "growth", "scale"]);

/** Body of `POST /billing/checkout`. */
export const PlanCheckoutBody = z.strictObject({
  plan: PaidPlanName,
  /**
   * #1412 (ADR-0172): where the browser comes back to, from the server's closed list: Manage → Billing (the default) or
   * the end of the first run. Never an address.
   */
  returnTo: z.enum(["billing", "onboarding"]).optional(),
});
export type PlanCheckoutBody = z.infer<typeof PlanCheckoutBody>;

/** Response of `POST /billing/checkout`: the provider's page, where the browser goes next. */
export const PlanCheckoutResponse = z.strictObject({ url: z.url() });
export type PlanCheckoutResponse = z.infer<typeof PlanCheckoutResponse>;

/** Query of `GET /billing/checkout/return`, where the provider sends the browser back. */
export const CheckoutReturnQuery = z.strictObject({
  outcome: z.enum(["success", "canceled"]),
  /** #1412 (ADR-0172): the reference the server gave the checkout, bound to its workspace, person and destination. */
  ref: z.string().max(64).optional(),
});

/** ADR-0152: response of `POST /billing/portal`: the provider's portal (card, invoices, cancellation). */
export const BillingPortalResponse = z.strictObject({ url: z.url() });
export type BillingPortalResponse = z.infer<typeof BillingPortalResponse>;

/** ADR-0152: body of `POST /billing/plan`, the paid plan the Owner moves the subscription to. */
export const PlanChangeBody = z.strictObject({ plan: PaidPlanName });
export type PlanChangeBody = z.infer<typeof PlanChangeBody>;

/**
 * ADR-0152: response of `POST /billing/plan`: a larger plan changes `now`, once the proration is paid; a smaller one at
 * `period_end`, with the renewal; `unchanged` when the subscription is already on it.
 */
export const PlanChangeResponse = z.strictObject({ when: z.enum(["now", "period_end", "unchanged"]) });
export type PlanChangeResponse = z.infer<typeof PlanChangeResponse>;

// #1340: Manage → Billing, the Owner's view of the workspace's plan, credits and storage. Amounts in millicredits
// (1 credit = 1,000, ADR-0146); the available balance goes below zero by at most one call per Run (ADR-0151).

const PlanName = z.enum(["trial", "starter", "growth", "scale", "enterprise", "internal"]);
const PlanStatusName = z.enum(["trial", "active", "past_due", "held", "canceled"]);
const Millicredits = z.number().int();

/** Response of `GET /billing`: only an Owner reads it; anyone else gets 404. */
export const BillingOverviewResponse = z.strictObject({
  plan: PlanName,
  status: PlanStatusName,
  /** `null` on the `internal` plan, the one of a workspace the operator never set a plan for. */
  cycle: z.strictObject({ startedAt: z.iso.datetime(), endsAt: z.iso.datetime() }).nullable(),
  /** When a failed payment made the plan past due; `null` unless it is `past_due` or `held` (ADR-0152). */
  pastDueSince: z.iso.datetime().nullable(),
  credits: z.strictObject({
    /** What Runs can still spend; below zero by at most one call per Run (ADR-0151). */
    availableMillicredits: Millicredits,
    /** What the open Runs hold, already out of the available balance. */
    reservedMillicredits: Millicredits.nonnegative(),
    /** The cycle's pool: what the plan's grants of the cycle gave, and how much of it was spent or is held. */
    cycleGrantedMillicredits: Millicredits.nonnegative(),
    cycleUsedMillicredits: Millicredits,
    /** #1352 (ADR-0157): whether the credits cover a new Run, by the admission's rule; always true in shadow. */
    coversNewRun: z.boolean(),
  }),
  /** The grants not expired yet, in the order credits are spent. */
  grants: z.array(
    z.strictObject({
      kind: z.enum(["plan_monthly", "promotional", "top_up", "operator_adjustment"]),
      amountMillicredits: Millicredits,
      remainingMillicredits: Millicredits,
      expiresAt: z.iso.datetime().nullable(),
    }),
  ),
  /** What the latest daily snapshot measured (ADR-0147) against the plan's limits; a `null` limit is none. */
  storage: z.strictObject({
    storedFileBytes: z.number().int().nonnegative(),
    storedFileBytesLimit: z.number().int().positive().nullable(),
    indexedChunks: z.number().int().nonnegative(),
    indexedChunksLimit: z.number().int().positive().nullable(),
  }),
  /** #1378: whether the reader handles payment, an Owner; a Manager sees Billing without payment data nor actions. */
  canManagePayments: z.boolean(),
  /**
   * The payment provider, when the server has one: the plans sold by checkout, whether the workspace already has a
   * customer (the portal needs one) and the plan of its live subscription, if any (a plan change needs one). `null`:
   * no checkout nor portal, the operator sets the plan; and always for whoever does not handle payment (#1378).
   */
  payments: z
    .strictObject({
      customer: z.boolean(),
      subscribedPlan: PaidPlanName.nullable(),
      /** ADR-0161: a charge whose fate the provider never told holds the automatic top-up until Agora settles it. */
      autoTopUpHeld: z.boolean(),
      plans: z.array(
        z.strictObject({
          plan: PaidPlanName,
          monthlyPriceUsdCents: z.number().int().positive(),
          credits: z.number().int().positive(),
        }),
      ),
    })
    .nullable(),
});
export type BillingOverviewResponse = z.infer<typeof BillingOverviewResponse>;

// ADR-0161: top-ups. An Owner buys a pack at the provider's checkout, granted by its paid invoice, and sets the automatic
// top-up, which charges the saved card when the balance falls below a threshold, within a monthly limit. Amounts in
// credits; which packs a plan sells is the domain's (the catalog's), so a size it does not sell is refused there.

const Credits = z.number().int().positive();

/** Body of `POST /billing/top-ups/checkout`: the pack's credits. */
export const TopUpCheckoutBody = z.strictObject({ credits: Credits });
export type TopUpCheckoutBody = z.infer<typeof TopUpCheckoutBody>;

/** Response of `POST /billing/top-ups/checkout`: the provider's page, where the browser goes next. */
export const TopUpCheckoutResponse = z.strictObject({ url: z.url() });
export type TopUpCheckoutResponse = z.infer<typeof TopUpCheckoutResponse>;

/** Body of `PUT /billing/auto-top-up`; saving it again resumes one a failed charge paused. */
export const AutoTopUpBody = z.strictObject({
  thresholdCredits: Credits,
  packCredits: Credits,
  monthlyLimitCredits: Credits,
});
export type AutoTopUpBody = z.infer<typeof AutoTopUpBody>;

/** Response of `GET` and `PUT /billing/auto-top-up`; `autoTopUp` is `null` when the Owner set none. */
export const AutoTopUpResponse = z.strictObject({
  autoTopUp: z
    .strictObject({
      thresholdCredits: Credits,
      packCredits: Credits,
      monthlyLimitCredits: Credits,
      /**
       * Why it stopped charging; `null` while it charges. `payment_failed` and `no_payment_method` last until the Owner
       * saves it again; `charge_unsettled` while a charge whose fate the payment provider never told is checked by
       * Agora's team (ADR-0161).
       */
      pausedReason: z.enum(["payment_failed", "no_payment_method", "charge_unsettled"]).nullable(),
      /**
       * What it charged this calendar month (UTC), counted against the monthly limit: the charges settled as paid in it,
       * and the open one.
       */
      chargedThisMonthCredits: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type AutoTopUpResponse = z.infer<typeof AutoTopUpResponse>;
/**
 * #1351 (ADR-0160): response of `GET /billing/warning`, the band of the web: the share of the cycle's pool the workspace
 * reached now, 50, 80 or 100 (%), or `null` below 50% and without a pool. An Owner or a Manager reads it (a share, never
 * money); anyone else gets 404.
 */
export const CreditWarningResponse = z.strictObject({
  threshold: z.union([z.literal(50), z.literal(80), z.literal(100)]).nullable(),
});
export type CreditWarningResponse = z.infer<typeof CreditWarningResponse>;

/** #1369 (ADR-0164): an agent's credit caps, in whole credits; `null`, no cap for that period. */
const AgentCreditCap = z.strictObject({
  mode: z.enum(["hard", "warn"]),
  dailyCredits: z.number().int().positive().max(100_000_000).nullable(),
  cycleCredits: z.number().int().positive().max(100_000_000).nullable(),
});

/**
 * #1369 (ADR-0164): response of `GET /billing/agent-caps`: each active agent of the workspace, its caps (`null`, none
 * set) and what it spent today (UTC) and in the plan's cycle, in whole credits. Only an Owner; anyone else gets 404.
 */
export const AgentCreditCapsResponse = z.strictObject({
  agents: z.array(
    z.strictObject({
      agentId: AgentId,
      name: z.string(),
      cap: AgentCreditCap.nullable(),
      spentTodayCredits: z.number().int().nonnegative(),
      spentInCycleCredits: z.number().int().nonnegative(),
    }),
  ),
});
export type AgentCreditCapsResponse = z.infer<typeof AgentCreditCapsResponse>;

/** #1369: path of `PUT /billing/agent-caps/:agentId`. */
export const AgentCreditCapParam = z.strictObject({ agentId: AgentId });

/** #1369: body of `PUT /billing/agent-caps/:agentId`, answered 204; an agent not of the workspace, or anyone but an Owner, gets 404. */
export const AgentCreditCapBody = AgentCreditCap;
export type AgentCreditCapBody = z.infer<typeof AgentCreditCapBody>;

/**
 * #1370 (ADR-0165): response of `GET /billing/spend-pause`: the workspace spent `spentCredits` of its cycle's
 * `poolCredits` within an hour at `pausedAt`, and its Routines fire on their own no more until an Owner resumes them;
 * `pause` is null when they are not paused. Only an Owner; anyone else gets 404.
 */
export const SpendPauseResponse = z.strictObject({
  pause: z
    .strictObject({
      pausedAt: z.iso.datetime(),
      spentCredits: z.number().int().nonnegative(),
      poolCredits: z.number().int().positive(),
    })
    .nullable(),
});
export type SpendPauseResponse = z.infer<typeof SpendPauseResponse>;
