import type { PlanFacts } from "../policy/index.ts";
import type { CreditGrantKind } from "./billing.schema.ts";

// ADR-0149: the plan catalog, the one place a plan's numbers are written. They are starting numbers (epic #1317,
// issue #1325) and change here only; a test fails when one of them is written anywhere else.

/** The plans, in order of size; `internal` is the plan of a workspace the operator never set one for. */
export const PLANS = ["trial", "starter", "growth", "scale", "enterprise", "internal"] as const;
export type PlanId = (typeof PLANS)[number];

/** Where a workspace's plan stands (ADR-0149); the closed list the `workspace_plan_status_check` repeats. */
const PLAN_STATUSES = ["trial", "active", "past_due", "held", "canceled"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export type PlanTerms = {
  /** What the plan costs a month, in US cents; `null` when it is by contract or not sold. */
  monthlyPriceUsdCents: number | null;
  /** The credits each cycle grants, and as what (ADR-0146); `null` when the operator grants them by contract. */
  cycleGrant: { credits: number; kind: Extract<CreditGrantKind, "plan_monthly" | "promotional"> } | null;
  /** When a cycle that starts at `start` ends; the cycle's grant expires with it. */
  cycleEnd: (start: Date) => Date;
  /** What a credit bought beyond the plan costs, in micro-dollars; `null` when none is sold on this plan. */
  extraCreditPriceMicroUsd: number | null;
  /** The bytes of files the workspace keeps (the Library's and the messages' attachments); `null` is no limit. */
  storedFileBytesLimit: number | null;
  /** The chunks of knowledge the Core keeps indexed for the workspace; `null` is no limit. */
  indexedChunksLimit: number | null;
  /** The models an agent may run on; `null` is every model of the catalog. */
  allowedModels: readonly string[] | null;
  /** The status a workspace gets when the operator sets this plan. */
  startsAs: Extract<PlanStatus, "trial" | "active">;
};

const GB = 1_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const days = (n: number) => (start: Date) => new Date(start.getTime() + n * DAY_MS);

/** `months` calendar months later, on the same day or the month's last (January 31 + 1 is the last of February). */
const monthsLater = (start: Date, months: number) => {
  const end = new Date(start);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return end;
};

const oneMonth = (start: Date) => monthsLater(start, 1);

const noLimits = {
  extraCreditPriceMicroUsd: null,
  storedFileBytesLimit: null,
  indexedChunksLimit: null,
  allowedModels: null,
} as const;

export const PLAN_CATALOG: Record<PlanId, PlanTerms> = {
  trial: {
    monthlyPriceUsdCents: 0,
    cycleGrant: { credits: 2_000, kind: "promotional" },
    cycleEnd: days(30),
    extraCreditPriceMicroUsd: null,
    storedFileBytesLimit: GB,
    indexedChunksLimit: 10_000,
    // The cheapest of the catalog by the price table (ADR-0145): up to US$ 0.30 in and US$ 1.20 out per million.
    allowedModels: ["gpt-6-luna", "claude-haiku-5-5", "deepseek-flash"],
    startsAs: "trial",
  },
  starter: {
    monthlyPriceUsdCents: 10_000,
    cycleGrant: { credits: 10_000, kind: "plan_monthly" },
    cycleEnd: oneMonth,
    // 1 credit = US$ 0.01 at the Starter's price (ADR-0146); the larger plans sell the extra credit at their own rate.
    extraCreditPriceMicroUsd: 10_000,
    storedFileBytesLimit: 10 * GB,
    indexedChunksLimit: 100_000,
    allowedModels: null,
    startsAs: "active",
  },
  growth: {
    monthlyPriceUsdCents: 35_000,
    cycleGrant: { credits: 40_000, kind: "plan_monthly" },
    cycleEnd: oneMonth,
    extraCreditPriceMicroUsd: 8_750,
    storedFileBytesLimit: 50 * GB,
    indexedChunksLimit: 500_000,
    allowedModels: null,
    startsAs: "active",
  },
  scale: {
    monthlyPriceUsdCents: 100_000,
    cycleGrant: { credits: 125_000, kind: "plan_monthly" },
    cycleEnd: oneMonth,
    extraCreditPriceMicroUsd: 8_000,
    storedFileBytesLimit: 200 * GB,
    indexedChunksLimit: 2_000_000,
    allowedModels: null,
    startsAs: "active",
  },
  // By contract: the operator grants the credits (`ops:credits`) and no limit applies until a contract says one.
  enterprise: { monthlyPriceUsdCents: null, cycleGrant: null, cycleEnd: oneMonth, ...noLimits, startsAs: "active" },
  // A workspace without a plan behaves as before plans existed: no limit, every model, no credits granted.
  internal: { monthlyPriceUsdCents: null, cycleGrant: null, cycleEnd: oneMonth, ...noLimits, startsAs: "active" },
};

/** Whether `name` is a plan of the catalog; the operator types it. */
export const isPlanId = (name: string): name is PlanId => PLANS.some((plan) => plan === name);

/** The facts the policy decides on (ADR-0149): the plan's limits and what the latest snapshot measured. */
export function planFactsOf(plan: PlanId, measured: { storedFileBytes: number; indexedChunks: number }): PlanFacts {
  const terms = PLAN_CATALOG[plan];
  return {
    allowedModels: terms.allowedModels,
    storedFileBytesLimit: terms.storedFileBytesLimit,
    indexedChunksLimit: terms.indexedChunksLimit,
    ...measured,
  };
}

/**
 * ADR-0161: the top-up packs a plan that sells extra credits offers, bought one at a time or charged by the automatic
 * top-up, in credits; each costs its credits at the plan's `extraCreditPriceMicroUsd`.
 */
export const TOP_UP_PACKS = [2_500, 10_000, 50_000] as const;

/** ADR-0161: the largest threshold and monthly limit of an automatic top-up, in credits: far above any plan's pool. */
export const AUTO_TOP_UP_MAX_CREDITS = 10_000_000;

/** ADR-0161: a top-up's credits expire this many calendar months after they are granted. */
const TOP_UP_VALID_MONTHS = 12;

/**
 * ADR-0161: what a pack of `credits` costs on `plan`, in US cents, rounded down: the customer never pays more than the
 * catalog's price of the credit. `null` when the plan sells no extra credit, or `credits` is not one of the packs.
 */
export function topUpPriceUsdCents(plan: PlanId, credits: number): number | null {
  const price = PLAN_CATALOG[plan].extraCreditPriceMicroUsd;
  if (price === null || !TOP_UP_PACKS.some((pack) => pack === credits)) return null;
  return Math.floor((credits * price) / 10_000);
}

/** ADR-0161: when a top-up granted at `at` expires: `TOP_UP_VALID_MONTHS` calendar months later. */
export const topUpExpiry = (at: Date): Date => monthsLater(at, TOP_UP_VALID_MONTHS);
