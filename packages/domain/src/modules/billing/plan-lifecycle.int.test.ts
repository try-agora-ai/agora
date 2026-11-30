import { expect, it } from "vitest";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { PaymentEvent, PaymentInvoice } from "../../ports/payment-provider.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { findCreditBalance } from "./credit-balance.ts";
import { changeWorkspacePlan, openBillingPortal, receivePaymentEvent, startPlanCheckout } from "./payments.ts";
import { findWorkspacePlan, holdOverduePlans, setWorkspacePlan } from "./workspace-plan.ts";

// ADR-0152: after the checkout, the plan's life told by the payment provider (faked behind our port): renewal,
// upgrade, downgrade, failed payment, grace, hold, recovery and cancellation, each repeated and out of order.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const JAN10 = new Date("2027-01-10T00:00:00.000Z");
const JAN25 = new Date("2027-01-25T12:00:00.000Z");
const JAN26 = new Date("2027-01-26T00:00:00.000Z");
const FEB10 = new Date("2027-02-10T00:00:00.000Z");
const FEB12 = new Date("2027-02-12T00:00:00.000Z");
const MAR10 = new Date("2027-03-10T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_MS = 7 * DAY_MS;
const urls = {
  returnTo: "billing" as const,
  sessionId: "session-of-the-test",
  returnUrls: () => ({ successUrl: "http://web.test/ok", cancelUrl: "http://web.test/cancel" }),
};

function setup(at = JAN10) {
  const payments = new FakePaymentProvider();
  let now = at;
  const deps = makeTestDeps({ clock: { now: () => now }, payments });
  return { deps, payments, moveTo: (to: Date) => (now = to) };
}
type Setup = ReturnType<typeof setup>;

/** An Owner whose workspace has a customer at the provider (`cus_fake_<n>`, in the order they checked out). */
async function checkedOut({ deps }: Setup, person = ada, name = "Acme") {
  const owner = await ownerOfNewWorkspace(deps, person, name);
  const started = await startPlanCheckout(deps, owner.auth, { plan: "starter", ...urls });
  if (!started.ok) throw new Error("the Owner's checkout opens");
  return owner;
}

function invoice({ payments }: Setup, written: Partial<PaymentInvoice> & { invoiceId: string }) {
  payments.invoices.set(written.invoiceId, {
    customerId: "cus_fake_1",
    paid: true,
    reason: "cycle",
    fromPlan: null,
    plan: "starter",
    periodStart: JAN10,
    periodEnd: FEB10,
    ...written,
  });
}

/** The world as the provider has it: Starter from Jan 10, upgraded to Growth on Jan 25 at noon, renewed on Feb 10. */
function januaryStarterThenGrowth(s: Setup, renewal: "none" | "paid" | "failed") {
  invoice(s, { invoiceId: "in_jan" });
  invoice(s, {
    invoiceId: "in_up",
    reason: "plan_change",
    plan: "growth",
    fromPlan: "starter",
    periodStart: JAN25,
    periodEnd: FEB10,
  });
  if (renewal !== "none") {
    invoice(s, { invoiceId: "in_feb", plan: "growth", periodStart: FEB10, periodEnd: MAR10, paid: renewal === "paid" });
  }
}

const paid = (invoiceId: string, eventId = `evt_${invoiceId}`): PaymentEvent => ({
  kind: "invoice_paid",
  eventId,
  invoiceId,
});
const failed = (invoiceId: string, eventId = `evt_fail_${invoiceId}`): PaymentEvent => ({
  kind: "payment_failed",
  eventId,
  invoiceId,
});

async function stateOf({ deps }: Setup, scope: WorkspaceScope) {
  const plan = await findWorkspacePlan(deps, scope);
  const balance = await findCreditBalance(deps, scope);
  return {
    plan: plan && [
      plan.plan,
      plan.status,
      plan.cycleStartedAt?.toISOString(),
      plan.cycleEndsAt?.toISOString(),
      plan.pastDueSince?.toISOString() ?? null,
    ],
    changedBy: plan?.changes.map((change) => change.changedBy),
    available: balance?.availableMillicredits,
    // Sorted: grants that expire together are consumed oldest first, and the order they came in is not the point here.
    grants: balance?.grants
      .map((g) => [g.amountMillicredits, g.expiresAt?.toISOString()] as const)
      .sort(([a, x], [b, y]) => (x ?? "").localeCompare(y ?? "") || a - b),
  };
}

// fails if: a renewal does not open the next cycle with its credits, or a renewal told again grants again
it("a renewal opens the next cycle and grants it once", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  invoice(s, { invoiceId: "in_jan" });
  invoice(s, { invoiceId: "in_feb", periodStart: FEB10, periodEnd: MAR10 });
  await receivePaymentEvent(s.deps, paid("in_jan"));

  s.moveTo(FEB10);
  await receivePaymentEvent(s.deps, paid("in_feb"));
  expect((await receivePaymentEvent(s.deps, paid("in_feb", "evt_again"))).result).toBe("duplicate");

  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["starter", "active", "2027-02-10T00:00:00.000Z", "2027-03-10T00:00:00.000Z", null],
    // The January grant expired with its cycle, by the ledger's rule.
    available: 10_000_000,
    grants: [
      [10_000_000, "2027-02-10T00:00:00.000Z"],
      [10_000_000, "2027-03-10T00:00:00.000Z"],
    ],
  });
});

// fails if: an upgrade waits for the renewal, its proration is not granted for what is left of the cycle, or its
// invoice told twice grants twice
it("an upgrade changes the plan at once and grants the difference for the rest of the cycle, once", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  invoice(s, { invoiceId: "in_jan" });
  await receivePaymentEvent(s.deps, paid("in_jan"));
  s.payments.subscriptions.set("sub_1", {
    subscriptionId: "sub_1",
    customerId: "cus_fake_1",
    plan: "starter",
    live: true,
    endedAt: null,
  });

  s.moveTo(JAN25);
  expect(await changeWorkspacePlan(s.deps, owner.auth, { plan: "growth" })).toEqual({
    ok: true,
    value: { when: "now" },
  });
  expect(s.payments.planChanges).toEqual([
    {
      subscriptionId: "sub_1",
      plan: "growth",
      when: "now",
      idempotencyKey: "plan_change:sub_1:starter:growth:2027-01-25T12:00",
    },
  ]);
  // The plan changes only when the provider says the proration was paid.
  expect((await stateOf(s, owner.auth)).plan?.[0]).toBe("starter");

  invoice(s, {
    invoiceId: "in_up",
    reason: "plan_change",
    plan: "growth",
    fromPlan: "starter",
    periodStart: JAN25,
    periodEnd: FEB10,
  });
  await receivePaymentEvent(s.deps, paid("in_up"));
  await receivePaymentEvent(s.deps, paid("in_up", "evt_up_again"));

  expect(await stateOf(s, owner.auth)).toEqual({
    plan: ["growth", "active", "2027-01-10T00:00:00.000Z", "2027-02-10T00:00:00.000Z", null],
    changedBy: ["provider:stripe", "provider:stripe"],
    available: 25_000_000,
    grants: [
      [10_000_000, "2027-02-10T00:00:00.000Z"],
      [15_000_000, "2027-02-10T00:00:00.000Z"],
    ],
  });
});

// fails if: a downgrade changes the plan before the cycle it was paid for ends, or the renewal does not bring it
it("a downgrade keeps the plan until the renewal brings the smaller one", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  invoice(s, { invoiceId: "in_jan", plan: "growth" });
  await receivePaymentEvent(s.deps, paid("in_jan"));
  s.payments.subscriptions.set("sub_1", {
    subscriptionId: "sub_1",
    customerId: "cus_fake_1",
    plan: "growth",
    live: true,
    endedAt: null,
  });

  s.moveTo(JAN25);
  expect(await changeWorkspacePlan(s.deps, owner.auth, { plan: "starter" })).toEqual({
    ok: true,
    value: { when: "period_end" },
  });
  expect(await changeWorkspacePlan(s.deps, owner.auth, { plan: "starter" })).toEqual({
    ok: true,
    value: { when: "unchanged" },
  });
  expect((await stateOf(s, owner.auth)).plan?.[0]).toBe("growth");

  s.moveTo(FEB10);
  invoice(s, { invoiceId: "in_feb", plan: "starter", periodStart: FEB10, periodEnd: MAR10 });
  await receivePaymentEvent(s.deps, paid("in_feb"));
  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["starter", "active", "2027-02-10T00:00:00.000Z", "2027-03-10T00:00:00.000Z", null],
    available: 10_000_000,
  });
});

// fails if: a failed renewal does not put the plan past due, the grace is restarted by a repeated failure, the plan
// is held before 7 days or not after, or the payment that comes in does not bring it back to active with the cycle
it("a failed payment, the grace, the hold and the recovery", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  invoice(s, { invoiceId: "in_jan" });
  await receivePaymentEvent(s.deps, paid("in_jan"));

  s.moveTo(FEB10);
  invoice(s, { invoiceId: "in_feb", periodStart: FEB10, periodEnd: MAR10, paid: false });
  expect((await receivePaymentEvent(s.deps, failed("in_feb"))).statusChange).toEqual({
    from: "active",
    to: "past_due",
  });
  s.moveTo(FEB12);
  expect((await receivePaymentEvent(s.deps, failed("in_feb", "evt_retry_failed"))).result).toBe("duplicate");
  expect((await stateOf(s, owner.auth)).plan).toEqual([
    "starter",
    "past_due",
    "2027-01-10T00:00:00.000Z",
    "2027-02-10T00:00:00.000Z",
    "2027-02-10T00:00:00.000Z",
  ]);

  s.moveTo(new Date(FEB10.getTime() + GRACE_MS - 1));
  expect(await holdOverduePlans(s.deps, { graceMs: GRACE_MS })).toEqual({ statusChanges: [] });
  s.moveTo(new Date(FEB10.getTime() + GRACE_MS));
  expect(await holdOverduePlans(s.deps, { graceMs: GRACE_MS })).toEqual({
    statusChanges: [{ from: "past_due", to: "held" }],
  });
  expect((await stateOf(s, owner.auth)).plan?.[1]).toBe("held");

  s.moveTo(new Date(FEB10.getTime() + GRACE_MS + DAY_MS));
  invoice(s, { invoiceId: "in_feb", periodStart: FEB10, periodEnd: MAR10, paid: true });
  await receivePaymentEvent(s.deps, paid("in_feb"));
  expect(await stateOf(s, owner.auth)).toEqual({
    plan: ["starter", "active", "2027-02-10T00:00:00.000Z", "2027-03-10T00:00:00.000Z", null],
    changedBy: ["provider:stripe", "provider:stripe", "system", "provider:stripe"],
    available: 10_000_000,
    grants: [
      [10_000_000, "2027-02-10T00:00:00.000Z"],
      [10_000_000, "2027-03-10T00:00:00.000Z"],
    ],
  });
});

// fails if: a failure told after the invoice was paid, or of a proration, puts the plan past due
it("a failure of an invoice paid since, or of a proration, changes nothing", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  invoice(s, { invoiceId: "in_jan" });
  invoice(s, {
    invoiceId: "in_up",
    reason: "plan_change",
    plan: "growth",
    fromPlan: "starter",
    periodStart: JAN25,
    paid: false,
  });
  await receivePaymentEvent(s.deps, paid("in_jan"));

  expect((await receivePaymentEvent(s.deps, failed("in_jan"))).result).toBe("already_paid");
  expect((await receivePaymentEvent(s.deps, failed("in_up"))).result).toBe("not_a_cycle");
  expect((await stateOf(s, owner.auth)).plan?.[1]).toBe("active");
});

// fails if: the end of the subscription does not cancel the plan, or the late end of an older one cancels the plan
// a newer subscription started
it("the end of the subscription cancels the plan; an older one ending late does not", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  invoice(s, { invoiceId: "in_jan" });
  await receivePaymentEvent(s.deps, paid("in_jan"));
  s.payments.subscriptions.set("sub_old", {
    subscriptionId: "sub_old",
    customerId: "cus_fake_1",
    plan: "starter",
    live: false,
    endedAt: JAN10,
  });
  s.payments.subscriptions.set("sub_1", {
    subscriptionId: "sub_1",
    customerId: "cus_fake_1",
    plan: "starter",
    live: false,
    endedAt: FEB10,
  });
  const ended = (subscriptionId: string): PaymentEvent => ({
    kind: "subscription_ended",
    eventId: `evt_end_${subscriptionId}`,
    subscriptionId,
  });

  expect((await receivePaymentEvent(s.deps, ended("sub_old"))).result).toBe("duplicate");
  s.moveTo(FEB10);
  expect((await receivePaymentEvent(s.deps, ended("sub_1"))).statusChange).toEqual({ from: "active", to: "canceled" });
  expect((await receivePaymentEvent(s.deps, ended("sub_1"))).result).toBe("duplicate");
  expect((await receivePaymentEvent(s.deps, ended("sub_missing"))).result).toBe("unknown_subscription");
  expect((await stateOf(s, owner.auth)).plan?.[1]).toBe("canceled");
});

/** A deterministic shuffle, so a failing order can be told again by its seed. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const left = [...items];
  const out: T[] = [];
  while (left.length > 0) out.push(...left.splice(Math.floor(random() * left.length), 1));
  return out;
}

/** Tells every event, each repeated, in the seed's order; one too early is told again later, as the provider would. */
async function deliverShuffled(s: Setup, events: PaymentEvent[], seed: number) {
  const queue = shuffled([...events, ...events], seed);
  for (let told = 0; queue.length > 0; told += 1) {
    if (told > 50) throw new Error(`seed ${seed}: the events never settled`);
    const event = queue.shift();
    if (event === undefined) break;
    if ((await receivePaymentEvent(s.deps, event)).result === "too_early") queue.push(event);
  }
}

const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

// fails if: some order of the provider's events, repeated and shuffled, ends in another plan or grants anything
// twice (issue #1335: no double grant in any sequence)
it.each(SEEDS)("mid-cycle, events told twice and shuffled (seed %i) end as in order", async (seed) => {
  const s = setup(JAN26);
  const owner = await checkedOut(s);
  januaryStarterThenGrowth(s, "none");
  await deliverShuffled(
    s,
    [{ kind: "checkout_completed", eventId: "evt_checkout", invoiceId: "in_jan" }, paid("in_jan"), paid("in_up")],
    seed,
  );
  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["growth", "active", "2027-01-10T00:00:00.000Z", "2027-02-10T00:00:00.000Z", null],
    available: 25_000_000,
    grants: [
      [10_000_000, "2027-02-10T00:00:00.000Z"],
      [15_000_000, "2027-02-10T00:00:00.000Z"],
    ],
  });
});

// fails if: after the renewal, a late January invoice or proration moves the plan back or grants an expired cycle
it.each(SEEDS)("after the renewal, events told twice and shuffled (seed %i) end as in order", async (seed) => {
  const s = setup(FEB12);
  const owner = await checkedOut(s);
  januaryStarterThenGrowth(s, "paid");
  await deliverShuffled(s, [paid("in_jan"), paid("in_up"), paid("in_feb")], seed);
  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["growth", "active", "2027-02-10T00:00:00.000Z", "2027-03-10T00:00:00.000Z", null],
    available: 40_000_000,
    grants: [[40_000_000, "2027-03-10T00:00:00.000Z"]],
  });
});

// fails if: someone other than the Owner opens the portal or changes the plan, or a workspace without a customer is
// sent to a portal of none
it("only the Owner opens the portal and changes the plan; without a subscription there is none to manage", async () => {
  const s = setup();
  const fresh = await ownerOfNewWorkspace(s.deps, linus, "Globex");
  expect(await openBillingPortal(s.deps, fresh.auth, { returnUrl: "http://web.test/manage" })).toEqual({
    ok: false,
    error: { code: "subscription_required" },
  });
  expect(await changeWorkspacePlan(s.deps, fresh.auth, { plan: "growth" })).toEqual({
    ok: false,
    error: { code: "subscription_required" },
  });

  const owner = await checkedOut(s);
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  for (const auth of [manager.auth, { ...manager.auth, role: "member" as const }]) {
    expect(await openBillingPortal(s.deps, auth, { returnUrl: "http://web.test/manage" })).toEqual({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await changeWorkspacePlan(s.deps, auth, { plan: "growth" })).toEqual({
      ok: false,
      error: { code: "not_found" },
    });
  }
  expect(await openBillingPortal(s.deps, owner.auth, { returnUrl: "http://web.test/manage" })).toEqual({
    ok: true,
    value: { url: "https://portal.fake/p/1" },
  });
  expect(s.payments.portals).toEqual([{ customerId: "cus_fake_1", returnUrl: "http://web.test/manage" }]);
  expect(s.payments.planChanges).toEqual([]);
});

// fails if: one workspace's Owner changes another's subscription, or one workspace's failed payment touches another
it("a plan change and a failed payment reach only their own workspace", async () => {
  const s = setup();
  const acme = await checkedOut(s);
  const globex = await checkedOut(s, linus, "Globex");
  invoice(s, { invoiceId: "in_acme" });
  invoice(s, { invoiceId: "in_globex", customerId: "cus_fake_2" });
  await receivePaymentEvent(s.deps, paid("in_acme"));
  await receivePaymentEvent(s.deps, paid("in_globex"));
  for (const [id, customerId] of [
    ["sub_acme", "cus_fake_1"],
    ["sub_globex", "cus_fake_2"],
  ] as const) {
    s.payments.subscriptions.set(id, { subscriptionId: id, customerId, plan: "starter", live: true, endedAt: null });
  }

  await changeWorkspacePlan(s.deps, globex.auth, { plan: "scale" });
  s.moveTo(FEB10);
  invoice(s, {
    invoiceId: "in_globex_feb",
    customerId: "cus_fake_2",
    periodStart: FEB10,
    periodEnd: MAR10,
    paid: false,
  });
  await receivePaymentEvent(s.deps, failed("in_globex_feb"));

  expect(s.payments.planChanges.map((change) => change.subscriptionId)).toEqual(["sub_globex"]);
  expect((await stateOf(s, acme.auth)).plan?.[1]).toBe("active");
  expect((await stateOf(s, globex.auth)).plan?.[1]).toBe("past_due");
});

/** Starter from Jan 10, to Growth with 80% of the cycle left, to Scale with half of it left: two prorations. */
function twoUpgrades(s: Setup) {
  invoice(s, { invoiceId: "in_jan" });
  invoice(s, {
    invoiceId: "in_growth",
    reason: "plan_change",
    plan: "growth",
    fromPlan: "starter",
    periodStart: new Date("2027-01-16T04:48:00.000Z"),
  });
  invoice(s, { invoiceId: "in_scale", reason: "plan_change", plan: "scale", fromPlan: "growth", periodStart: JAN25 });
}

// fails if: two upgrades in one cycle end on the older plan when their webhooks arrive out of order or again, or the
// prorations depend on the order: each grants its own difference once (review of #1335)
it.each(SEEDS)("two upgrades in a cycle, told twice and shuffled (seed %i), end on the latest plan", async (seed) => {
  const s = setup(JAN26);
  const owner = await checkedOut(s);
  twoUpgrades(s);
  await deliverShuffled(s, [paid("in_jan"), paid("in_growth"), paid("in_scale")], seed);
  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["scale", "active", "2027-01-10T00:00:00.000Z", "2027-02-10T00:00:00.000Z", null],
    available: 76_500_000,
    grants: [
      [10_000_000, "2027-02-10T00:00:00.000Z"],
      [24_000_000, "2027-02-10T00:00:00.000Z"],
      [42_500_000, "2027-02-10T00:00:00.000Z"],
    ],
  });
});

// fails if: the operator setting the plan an upgrade moved the cycle to grants that plan's whole cycle again on top
// of the base and the proration (review of #1335)
it("the operator setting the upgraded plan within the cycle grants nothing more", async () => {
  const s = setup(JAN26);
  const owner = await checkedOut(s);
  januaryStarterThenGrowth(s, "none");
  await receivePaymentEvent(s.deps, paid("in_jan"));
  await receivePaymentEvent(s.deps, paid("in_up"));

  const set = await setWorkspacePlan(s.deps, owner.auth, { plan: "growth", actor: "operator:gabriel" });

  expect(set).toMatchObject({ ok: true, value: { changed: false, grantedMillicredits: 0 } });
  expect((await stateOf(s, owner.auth)).available).toBe(25_000_000);
});
