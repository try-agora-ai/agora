import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { findCreditBalance } from "./credit-balance.ts";
import { receivePaymentEvent, startPlanCheckout } from "./payments.ts";
import {
  findAutoTopUp,
  removeAutoTopUp,
  setAutoTopUp,
  startTopUpCheckout,
  topUpIfLow,
  topUpLowBalances,
} from "./top-ups.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

// ADR-0161: top-up packs bought at the checkout and granted by their paid invoice, and the automatic top-up, which
// charges the saved card below the Owner's threshold, once at a time and within the monthly limit, through the
// payment provider faked behind our port (it keeps one charge per idempotency key, as Stripe does).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const NOW = new Date("2027-01-10T09:00:00.000Z");
const urls = { successUrl: "http://web.test/ok", cancelUrl: "http://web.test/cancel" };
const MINUTE = 60_000;

function setup() {
  const payments = new FakePaymentProvider();
  let now = NOW;
  const deps = makeTestDeps({ clock: { now: () => now }, payments });
  return { deps, payments, moveTo: (at: Date) => (now = at) };
}
type Setup = ReturnType<typeof setup>;

/**
 * An Owner whose workspace is on `plan`, paid at the checkout: the plan's cycle is granted, and the workspace has a
 * customer at the provider.
 */
async function subscribed({ deps, payments }: Setup, person = ada, plan: "starter" | "growth" = "starter") {
  const owner = await ownerOfNewWorkspace(deps, person, person.name);
  const started = await startPlanCheckout(deps, owner.auth, { plan, ...urls });
  if (!started.ok) throw new Error("the Owner's checkout opens");
  const customerId = payments.checkouts.at(-1)?.customerId;
  if (customerId === undefined) throw new Error("the checkout made no customer");
  const invoiceId = `in_cycle_${customerId}`;
  payments.invoices.set(invoiceId, {
    invoiceId,
    customerId,
    paid: true,
    reason: "cycle",
    plan,
    fromPlan: null,
    periodStart: new Date("2027-01-10T08:00:00.000Z"),
    periodEnd: new Date("2027-02-10T08:00:00.000Z"),
  });
  await receivePaymentEvent(deps, { kind: "invoice_paid", eventId: `evt_${invoiceId}`, invoiceId });
  return { ...owner, customerId };
}

async function available({ deps }: Setup, scope: WorkspaceScope) {
  return (await findCreditBalance(deps, scope))?.availableMillicredits;
}

async function topUpGrants({ deps }: Setup, scope: WorkspaceScope) {
  const balance = await findCreditBalance(deps, scope);
  return balance?.grants
    .filter((grant) => grant.kind === "top_up")
    .map((grant) => [grant.amountMillicredits, grant.expiresAt?.toISOString()]);
}

/** A rule whose threshold is above any balance these tests reach, so every trigger wants a pack. */
async function alwaysBelow({ deps }: Setup, auth: AuthContext, monthlyLimitCredits = 7_500) {
  const set = await setAutoTopUp(deps, auth, { thresholdCredits: 1_000_000, packCredits: 2_500, monthlyLimitCredits });
  if (!set.ok) throw new Error(`the rule is saved: ${set.error.code}`);
}

// fails if: a pack is not sold at the plan's price of the extra credit, or its paid invoice grants other than the
// pack's credits for 12 months, or grants twice when the checkout and the invoice tell it at once and again
it("a pack bought at the checkout is granted once by its paid invoice, however often it is told", async () => {
  const s = setup();
  const owner = await subscribed(s);
  expect(await startTopUpCheckout(s.deps, owner.auth, { credits: 10_000, ...urls })).toEqual({
    ok: true,
    value: { url: "https://checkout.fake/t/1" },
  });
  expect(s.payments.topUpCheckouts).toEqual([
    { customerId: owner.customerId, credits: 10_000, amountUsdCents: 10_000 },
  ]);
  s.payments.invoices.set("in_pack", {
    invoiceId: "in_pack",
    customerId: owner.customerId,
    paid: true,
    reason: "top_up",
    plan: null,
    fromPlan: null,
    periodStart: NOW,
    periodEnd: NOW,
    topUpCredits: 10_000,
  });
  const before = await available(s, owner.auth);

  await Promise.all([
    receivePaymentEvent(s.deps, { kind: "checkout_completed", eventId: "evt_1", invoiceId: "in_pack" }),
    receivePaymentEvent(s.deps, { kind: "invoice_paid", eventId: "evt_2", invoiceId: "in_pack" }),
  ]);
  const again = await receivePaymentEvent(s.deps, { kind: "invoice_paid", eventId: "evt_3", invoiceId: "in_pack" });

  expect(again.result).toBe("duplicate");
  expect((await available(s, owner.auth)) ?? 0).toBe((before ?? 0) + 10_000_000);
  expect(await topUpGrants(s, owner.auth)).toEqual([[10_000_000, "2028-01-10T09:00:00.000Z"]]);
});

// fails if: an unpaid pack invoice, or one naming a pack we do not sell, grants anything
it("an unpaid pack invoice, or one of a pack we do not sell, grants nothing", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const pack = { customerId: owner.customerId, reason: "top_up" as const, plan: null, fromPlan: null };
  const period = { periodStart: NOW, periodEnd: NOW };
  s.payments.invoices.set("in_open", { invoiceId: "in_open", paid: false, topUpCredits: 2_500, ...pack, ...period });
  s.payments.invoices.set("in_odd", { invoiceId: "in_odd", paid: true, topUpCredits: 3_000, ...pack, ...period });
  const before = await available(s, owner.auth);

  const open = await receivePaymentEvent(s.deps, { kind: "invoice_paid", eventId: "evt_o", invoiceId: "in_open" });
  const odd = await receivePaymentEvent(s.deps, { kind: "invoice_paid", eventId: "evt_d", invoiceId: "in_odd" });

  expect([open.result, odd.result]).toEqual(["not_paid", "unknown_price"]);
  expect(await available(s, owner.auth)).toBe(before);
  expect(await topUpGrants(s, owner.auth)).toEqual([]);
});

// fails if: a plan that sells no extra credit (the Trial) sells a pack, a size we do not sell is accepted, the Growth's
// rate is not the pack's price (rounded down), or someone who is not the Owner buys one
it("only an Owner of a plan that sells extra credits buys a pack of our sizes, at the plan's rate", async () => {
  const s = setup();
  const trial = await ownerOfNewWorkspace(s.deps, linus, "Globex");
  const owner = await subscribed(s, ada, "growth");
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");

  expect(await startTopUpCheckout(s.deps, trial.auth, { credits: 2_500, ...urls })).toEqual({
    ok: false,
    error: { code: "top_up_unavailable" },
  });
  expect(await startTopUpCheckout(s.deps, owner.auth, { credits: 3_000, ...urls })).toEqual({
    ok: false,
    error: { code: "invalid_top_up" },
  });
  expect(await startTopUpCheckout(s.deps, manager.auth, { credits: 2_500, ...urls })).toEqual({
    ok: false,
    error: { code: "not_found" },
  });
  const started = await startTopUpCheckout(s.deps, owner.auth, { credits: 2_500, ...urls });

  expect(started.ok).toBe(true);
  expect(s.payments.topUpCheckouts).toEqual([{ customerId: owner.customerId, credits: 2_500, amountUsdCents: 2_187 }]);
});

// fails if: two triggers at once each charge the card for the same fall below the threshold (the double charge the
// issue forbids), or the one charge is granted twice
it("twenty triggers at once charge the saved card once and grant its pack once", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const before = (await available(s, owner.auth)) ?? 0;
  // The Starter's 10,000 credits, below 11,000: one pack of 2,500 lifts the balance above it.
  expect(before).toBe(10_000_000);
  const set = await setAutoTopUp(s.deps, owner.auth, {
    thresholdCredits: 11_000,
    packCredits: 2_500,
    monthlyLimitCredits: 50_000,
  });
  expect(set.ok).toBe(true);

  const outcomes = await Promise.all(
    Array.from({ length: 20 }, () => topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)),
  );

  expect(outcomes.filter((o) => o.outcome === "charged")).toHaveLength(1);
  expect(new Set(outcomes.map((o) => o.outcome))).toEqual(new Set(["charged", "in_flight", "above_threshold"]));
  const workspaceRef = toPublicId("workspace", owner.auth.workspaceId);
  expect(s.payments.topUpCharges.map((c) => [c.credits, c.amountUsdCents, c.idempotencyKey])).toEqual([
    [2_500, 2_500, `auto_top_up:${workspaceRef}:2027-01:1`],
  ]);
  expect(await available(s, owner.auth)).toBe(before + 2_500_000);
});

// fails if: the charges of a month go beyond the monthly limit, under bursts of triggers at once, or the next month
// does not charge again
it("bursts of triggers never charge beyond the monthly limit, and the next month charges again", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth, 7_500);
  const before = (await available(s, owner.auth)) ?? 0;

  for (let round = 0; round < 6; round++) {
    s.moveTo(new Date(NOW.getTime() + round * MINUTE));
    await Promise.all(Array.from({ length: 8 }, () => topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)));
  }

  expect(s.payments.topUpCharges.map((c) => c.idempotencyKey.slice(-9))).toEqual([
    "2027-01:1",
    "2027-01:2",
    "2027-01:3",
  ]);
  expect(await available(s, owner.auth)).toBe(before + 7_500_000);
  const view = await findAutoTopUp(s.deps, owner.auth);
  expect(view.ok && view.value?.chargedThisMonthCredits).toBe(7_500);

  s.moveTo(new Date("2027-02-01T00:00:00.000Z"));
  expect((await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).outcome).toBe("charged");
  expect(s.payments.topUpCharges.at(-1)?.idempotencyKey.slice(-9)).toBe("2027-02:1");
});

// fails if: a declined card grants credits, the rule keeps charging a card that declines, a declined charge counts
// toward the month's limit, or saving the rule again does not resume it
it("a declined card grants nothing and pauses the rule until the Owner saves it again", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth);
  const before = await available(s, owner.auth);
  s.payments.card = "declines";

  const declined = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  s.payments.card = "pays";
  s.moveTo(new Date(NOW.getTime() + 10 * MINUTE));
  const paused = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);

  expect([declined.outcome, paused.outcome]).toEqual(["declined", "off"]);
  expect(await available(s, owner.auth)).toBe(before);
  expect(await topUpGrants(s, owner.auth)).toEqual([]);
  expect(await findAutoTopUp(s.deps, owner.auth)).toEqual({
    ok: true,
    value: {
      thresholdCredits: 1_000_000,
      packCredits: 2_500,
      monthlyLimitCredits: 7_500,
      pausedReason: "payment_failed",
      chargedThisMonthCredits: 0,
    },
  });
  // The declined invoice told by the provider grants nothing either.
  const failedInvoice = s.payments.topUpCharges[0]?.result;
  if (failedInvoice?.outcome !== "declined") throw new Error("the charge was declined");
  const told = await receivePaymentEvent(s.deps, {
    kind: "invoice_paid",
    eventId: "evt_declined",
    invoiceId: failedInvoice.invoiceId,
  });
  expect(told.result).toBe("not_paid");

  await alwaysBelow(s, owner.auth);
  expect((await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).outcome).toBe("charged");
  expect(await available(s, owner.auth)).toBe((before ?? 0) + 2_500_000);
});

// fails if: a customer without a saved card is charged, or the rule keeps trying
it("without a saved card nothing is charged nor granted, and the rule pauses", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth);
  const before = await available(s, owner.auth);
  s.payments.card = "missing";

  expect((await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).outcome).toBe("declined");

  expect(await available(s, owner.auth)).toBe(before);
  const view = await findAutoTopUp(s.deps, owner.auth);
  expect(view.ok && view.value?.pausedReason).toBe("no_payment_method");
});

// fails if: a charge the provider did not answer is charged anew (a second charge) instead of asked again with the same
// key, is asked again while it may still be in flight, or its pack is granted twice when its invoice's webhook arrives
it("a charge the provider did not answer is asked again with the same key, and its pack is granted once", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth);
  const before = (await available(s, owner.auth)) ?? 0;
  s.payments.card = "unreachable";

  await expect(topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).rejects.toThrow("the provider is down");
  s.payments.card = "pays";
  s.moveTo(new Date(NOW.getTime() + 2 * MINUTE));
  const soon = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  s.moveTo(new Date(NOW.getTime() + 6 * MINUTE));
  const later = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  const charged = s.payments.topUpCharges[0]?.result;
  if (charged?.outcome !== "paid") throw new Error("the charge was paid");
  const told = await receivePaymentEvent(s.deps, {
    kind: "invoice_paid",
    eventId: "evt_paid",
    invoiceId: charged.invoiceId,
  });

  expect([soon.outcome, later.outcome, told.result]).toEqual(["in_flight", "charged", "duplicate"]);
  const workspaceRef = toPublicId("workspace", owner.auth.workspaceId);
  expect(s.payments.topUpCharges.map((c) => c.idempotencyKey)).toEqual([`auto_top_up:${workspaceRef}:2027-01:1`]);
  expect(await available(s, owner.auth)).toBe(before + 2_500_000);
});

// fails if: a charge whose answer was lost, given up after a day, frees its share of the monthly limit, so a second
// charge passes the limit once the first one's paid invoice arrives late (review of #1353)
it("a charge given up unanswered still counts toward the monthly limit, and its late paid invoice grants it", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth, 2_500);
  const before = (await available(s, owner.auth)) ?? 0;
  s.payments.card = "paid_unanswered";

  await expect(topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).rejects.toThrow("the answer was lost");
  s.payments.card = "pays";
  s.moveTo(new Date(NOW.getTime() + 24 * 60 * MINUTE));
  const givenUp = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  const next = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  const charged = s.payments.topUpCharges[0]?.result;
  if (charged?.outcome !== "paid") throw new Error("the lost charge was paid");
  const late = await receivePaymentEvent(s.deps, {
    kind: "invoice_paid",
    eventId: "evt_late",
    invoiceId: charged.invoiceId,
  });

  expect([givenUp.outcome, next.outcome, late.result]).toEqual(["abandoned", "monthly_limit", "applied"]);
  expect(s.payments.topUpCharges).toHaveLength(1);
  expect(await available(s, owner.auth)).toBe(before + 2_500_000);
  const view = await findAutoTopUp(s.deps, owner.auth);
  expect(view.ok && view.value?.chargedThisMonthCredits).toBe(2_500);
});

// fails if: a charge asked again that finds no saved card is taken as failed, freeing its share of the monthly limit,
// though its first try may have been paid (confirmation review of #1353)
it("a charge asked again without a saved card still counts toward the limit, and pauses the rule", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth, 2_500);
  const before = (await available(s, owner.auth)) ?? 0;
  s.payments.card = "paid_unanswered";

  await expect(topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).rejects.toThrow("the answer was lost");
  s.payments.card = "missing";
  s.moveTo(new Date(NOW.getTime() + 6 * MINUTE));
  const retried = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  const paused = await findAutoTopUp(s.deps, owner.auth);
  s.payments.card = "pays";
  await alwaysBelow(s, owner.auth, 2_500);
  const next = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  const charged = s.payments.topUpCharges[0]?.result;
  if (charged?.outcome !== "paid") throw new Error("the lost charge was paid");
  const late = await receivePaymentEvent(s.deps, {
    kind: "invoice_paid",
    eventId: "evt_late",
    invoiceId: charged.invoiceId,
  });

  expect([retried.outcome, next.outcome, late.result]).toEqual(["declined", "monthly_limit", "applied"]);
  expect(paused.ok && paused.value?.pausedReason).toBe("no_payment_method");
  expect(s.payments.topUpCharges).toHaveLength(1);
  expect(await available(s, owner.auth)).toBe(before + 2_500_000);
  const view = await findAutoTopUp(s.deps, owner.auth);
  expect(view.ok && view.value?.chargedThisMonthCredits).toBe(2_500);
});

// fails if: a slow first try that finds no card frees the limit after a retry that overtook it was paid with its
// answer lost (second confirmation review of #1353)
it("a slow first try without a card does not free the limit when a retry overtook it", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth, 2_500);
  const before = (await available(s, owner.auth)) ?? 0;
  const held = s.payments.holdNextCharge();

  const slow = topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  await expect.poll(() => s.payments.waitingCharges).toBe(1);
  s.moveTo(new Date(NOW.getTime() + 6 * MINUTE));
  s.payments.card = "paid_unanswered";
  await expect(topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).rejects.toThrow("the answer was lost");
  s.payments.card = "missing";
  held.release();
  const slowOutcome = (await slow).outcome;
  s.payments.card = "pays";
  await alwaysBelow(s, owner.auth, 2_500);
  const next = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);
  const charged = s.payments.topUpCharges[0]?.result;
  if (charged?.outcome !== "paid") throw new Error("the overtaking retry was paid");
  const late = await receivePaymentEvent(s.deps, {
    kind: "invoice_paid",
    eventId: "evt_late",
    invoiceId: charged.invoiceId,
  });

  expect([slowOutcome, next.outcome, late.result]).toEqual(["declined", "monthly_limit", "applied"]);
  expect(s.payments.topUpCharges).toHaveLength(1);
  expect(await available(s, owner.auth)).toBe(before + 2_500_000);
});

// fails if: once a charge is asked again, every later trigger asks it again too, at once, instead of waiting for the
// retry's own time
it("a retried charge is not asked again by every trigger while the retry may still be in flight", async () => {
  const s = setup();
  const owner = await subscribed(s);
  await alwaysBelow(s, owner.auth, 2_500);
  s.payments.card = "unreachable";

  await expect(topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).rejects.toThrow("the provider is down");
  s.moveTo(new Date(NOW.getTime() + 6 * MINUTE));
  await expect(topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).rejects.toThrow("the provider is down");
  s.moveTo(new Date(NOW.getTime() + 8 * MINUTE));
  const soon = await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth);

  expect(soon.outcome).toBe("in_flight");
});

/** A small seeded generator (mulberry32), so a failing order is replayed by its seed. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const CARDS = ["pays", "declines", "missing", "unreachable", "paid_unanswered"] as const;
const STEPS_MS = [0, 2 * MINUTE, 6 * MINUTE, 24 * 60 * MINUTE];
const LAST_OF_MONTH = new Date("2027-01-31T22:00:00.000Z").getTime();

// fails if: any order of the provider's answers (paid, declined, no card, down, paid with the answer lost), retries,
// days passing, late paid invoices and rules saved again lets what the provider charged in the month pass the monthly
// limit, or grants other than what was paid, once (ADR-0161: only the provider's final word frees the limit)
it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
  "seed %i: whatever the order of events, the month never charges past its limit",
  async (seed) => {
    const s = setup();
    const owner = await subscribed(s);
    const limit = 7_500;
    await alwaysBelow(s, owner.auth, limit);
    const random = seeded(seed);
    const pick = <T>(items: readonly T[]): T => {
      const item = items[Math.floor(random() * items.length)];
      if (item === undefined) throw new Error("nothing to pick from");
      return item;
    };
    const before = (await available(s, owner.auth)) ?? 0;
    const paidAtProvider = () =>
      s.payments.topUpCharges.filter((c) => c.result.outcome === "paid").reduce((sum, c) => sum + c.credits, 0);
    const deliver = (invoiceId: string) =>
      receivePaymentEvent(s.deps, { kind: "invoice_paid", eventId: `evt_${invoiceId}_${random()}`, invoiceId });
    let at = NOW.getTime();

    for (let step = 0; step < 40; step++) {
      const action = pick(["trigger", "trigger", "trigger", "time", "webhook", "save"] as const);
      if (action === "trigger") {
        s.payments.card = pick(CARDS);
        await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth).catch((error: Error) => {
          if (!error.message.startsWith("FakePaymentProvider")) throw error;
        });
      } else if (action === "time") {
        at = Math.min(at + pick(STEPS_MS), LAST_OF_MONTH);
        s.moveTo(new Date(at));
      } else if (action === "webhook") {
        const paid = s.payments.topUpCharges.filter((c) => c.result.outcome === "paid");
        const charge = paid.length > 0 ? pick(paid) : undefined;
        if (charge?.result.outcome === "paid") await deliver(charge.result.invoiceId);
      } else {
        await alwaysBelow(s, owner.auth, limit);
      }

      const view = await findAutoTopUp(s.deps, owner.auth);
      const granted = ((await available(s, owner.auth)) ?? 0) - before;
      expect(paidAtProvider()).toBeLessThanOrEqual(limit);
      if (!view.ok || view.value === null) throw new Error("the rule is set");
      expect(view.value.chargedThisMonthCredits).toBeLessThanOrEqual(limit);
      expect(granted).toBeLessThanOrEqual(paidAtProvider() * 1000);
    }

    for (const charge of s.payments.topUpCharges) {
      if (charge.result.outcome === "paid") await deliver(charge.result.invoiceId);
    }
    expect((await available(s, owner.auth)) ?? 0).toBe(before + paidAtProvider() * 1000);
  },
);

// fails if: the sweep tops up a workspace above its threshold, one without a rule, or reaches across workspaces
it("the sweep tops up only the workspaces below their own threshold", async () => {
  const s = setup();
  const low = await subscribed(s, ada);
  const high = await subscribed(s, linus);
  await alwaysBelow(s, low.auth);
  const set = await setAutoTopUp(s.deps, high.auth, {
    thresholdCredits: 100,
    packCredits: 2_500,
    monthlyLimitCredits: 7_500,
  });
  expect(set.ok).toBe(true);
  const highBefore = await available(s, high.auth);
  const lowBefore = (await available(s, low.auth)) ?? 0;

  await topUpLowBalances({ ...s.deps, payments: s.payments });

  expect(s.payments.topUpCharges.map((c) => c.customerId)).toEqual([low.customerId]);
  expect(await available(s, low.auth)).toBe(lowBefore + 2_500_000);
  expect(await available(s, high.auth)).toBe(highBefore);
});

// fails if: someone who is not the Owner reads, sets or removes the rule, a rule that cannot hold a pack a month or of
// a size we do not sell is saved, a workspace with no customer (no card to charge) or on the Trial gets one, a rule
// turned off still charges, or one saved again stays off
it("only an Owner with a paid plan sets a valid automatic top-up, and a removed one charges nothing", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const trial = await ownerOfNewWorkspace(s.deps, linus, "Globex");
  const rule = { thresholdCredits: 1_000_000, packCredits: 2_500, monthlyLimitCredits: 7_500 };
  const notFound = { ok: false, error: { code: "not_found" } };

  expect(await setAutoTopUp(s.deps, manager.auth, rule)).toEqual(notFound);
  expect(await findAutoTopUp(s.deps, manager.auth)).toEqual(notFound);
  expect(await removeAutoTopUp(s.deps, manager.auth)).toEqual(notFound);
  expect(await setAutoTopUp(s.deps, trial.auth, rule)).toEqual({ ok: false, error: { code: "top_up_unavailable" } });
  expect(await setAutoTopUp(s.deps, owner.auth, { ...rule, monthlyLimitCredits: 2_000 })).toEqual({
    ok: false,
    error: { code: "invalid_top_up" },
  });
  expect(await setAutoTopUp(s.deps, owner.auth, { ...rule, packCredits: 3_000 })).toEqual({
    ok: false,
    error: { code: "invalid_top_up" },
  });
  expect(await findAutoTopUp(s.deps, owner.auth)).toEqual({ ok: true, value: null });

  expect((await setAutoTopUp(s.deps, owner.auth, rule)).ok).toBe(true);
  expect(await removeAutoTopUp(s.deps, owner.auth)).toEqual({ ok: true, value: null });
  expect(await findAutoTopUp(s.deps, owner.auth)).toEqual({ ok: true, value: null });
  expect((await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).outcome).toBe("off");
  expect(await topUpLowBalances({ ...s.deps, payments: s.payments })).toEqual({ entries: [] });
  expect(s.payments.topUpCharges).toEqual([]);
  // Saved again, it is on again.
  expect((await setAutoTopUp(s.deps, owner.auth, rule)).ok).toBe(true);
  expect((await topUpIfLow({ ...s.deps, payments: s.payments }, owner.auth)).outcome).toBe("charged");
});

// fails if: a Starter workspace that never paid at our checkout (the operator set its plan) gets a rule with no card to
// charge
it("a workspace with no customer at the provider is told to subscribe first", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada, "Acme");
  await setWorkspacePlan(s.deps, owner.auth, { plan: "starter", actor: "operator:test" });

  expect(
    await setAutoTopUp(s.deps, owner.auth, { thresholdCredits: 10, packCredits: 2_500, monthlyLimitCredits: 2_500 }),
  ).toEqual({ ok: false, error: { code: "subscription_required" } });
});
