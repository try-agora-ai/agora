import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { PaymentInvoice } from "../../ports/payment-provider.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { findCreditBalance } from "./credit-balance.ts";
import { receivePaymentEvent, startPlanCheckout } from "./payments.ts";
import { findWorkspacePlan, setWorkspacePlan } from "./workspace-plan.ts";

// ADR-0150: the checkout of a paid plan, and the paid invoice that puts the workspace on it and grants the cycle's
// credits once, through the payment provider faked behind our port.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const NOW = new Date("2027-01-10T09:00:00.000Z");
const PERIOD_START = new Date("2027-01-10T08:59:00.000Z");
const PERIOD_END = new Date("2027-02-10T08:59:00.000Z");
const successUrl = "http://web.test/api/billing/checkout/return";
const urls = {
  returnTo: "billing" as const,
  sessionId: "session-of-the-test",
  returnUrls: () => ({ successUrl, cancelUrl: "http://web.test/cancel" }),
};

function setup() {
  const payments = new FakePaymentProvider();
  let now = NOW;
  const deps = makeTestDeps({ clock: { now: () => now }, payments });
  return { deps, payments, moveTo: (at: Date) => (now = at) };
}
type Setup = ReturnType<typeof setup>;

/** An Owner of a new workspace who opened a checkout: the workspace has a customer at the provider. */
async function checkedOut({ deps }: Setup, person = ada, name = "Acme") {
  const owner = await ownerOfNewWorkspace(deps, person, name);
  const started = await startPlanCheckout(deps, owner.auth, { plan: "starter", ...urls });
  if (!started.ok) throw new Error("the Owner's checkout opens");
  return owner;
}

function paidInvoice(
  { payments }: Setup,
  customerId: string,
  invoice: Partial<PaymentInvoice> & { invoiceId: string },
): PaymentInvoice {
  const written = {
    customerId,
    paid: true,
    reason: "cycle" as const,
    fromPlan: null,
    plan: "starter" as const,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    ...invoice,
  };
  payments.invoices.set(written.invoiceId, written);
  return written;
}

async function stateOf({ deps }: Setup, scope: WorkspaceScope) {
  const plan = await findWorkspacePlan(deps, scope);
  const balance = await findCreditBalance(deps, scope);
  return {
    plan: plan && [plan.plan, plan.status, plan.cycleStartedAt?.toISOString(), plan.cycleEndsAt?.toISOString()],
    changedBy: plan?.changes.map((change) => change.changedBy),
    available: balance?.availableMillicredits,
    grants: balance?.grants.map((g) => [g.kind, g.amountMillicredits, g.expiresAt?.toISOString(), g.grantedBy]),
  };
}

const paid = (invoiceId: string, eventId = `evt_${invoiceId}`) =>
  ({ kind: "invoice_paid", eventId, invoiceId }) as const;

// fails if: the checkout is not opened for the plan, the customer is created again on a second checkout, or the
// customer carries anything but the workspace's public id
it("an Owner's checkout creates the workspace's customer once and returns the provider's page", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  expect(await startPlanCheckout(s.deps, owner.auth, { plan: "growth", ...urls })).toEqual({
    ok: true,
    value: { url: "https://checkout.fake/c/1" },
  });
  expect(await startPlanCheckout(s.deps, owner.auth, { plan: "scale", ...urls })).toEqual({
    ok: true,
    value: { url: "https://checkout.fake/c/2" },
  });

  const workspaceRef = toPublicId("workspace", owner.auth.workspaceId);
  expect(s.payments.customers).toEqual([
    { customerId: "cus_fake_1", workspaceRef, idempotencyKey: `customer:${workspaceRef}` },
  ]);
  expect(s.payments.checkouts).toEqual([
    { customerId: "cus_fake_1", plan: "growth", workspaceRef, successUrl },
    { customerId: "cus_fake_1", plan: "scale", workspaceRef, successUrl },
  ]);
});

// fails if: two first checkouts at once link the workspace to two customers
it("two first checkouts at once link the workspace to one customer", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  await Promise.all([
    startPlanCheckout(s.deps, owner.auth, { plan: "starter", ...urls }),
    startPlanCheckout(s.deps, owner.auth, { plan: "starter", ...urls }),
  ]);

  expect(new Set(s.payments.checkouts.map((checkout) => checkout.customerId))).toEqual(new Set(["cus_fake_1"]));
});

// fails if: someone who is not the Owner opens a checkout, or a server without a provider offers one (issue #1333)
it("only an Owner opens a checkout; a Manager, a member and a server without a provider find nothing", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(s.deps, owner.auth.workspaceId, linus, "member");

  for (const person of [manager, member]) {
    expect(await startPlanCheckout(s.deps, person.auth, { plan: "starter", ...urls })).toEqual({
      ok: false,
      error: { code: "not_found" },
    });
  }
  const { payments: _, ...withoutProvider } = s.deps;
  expect(await startPlanCheckout(withoutProvider, owner.auth, { plan: "starter", ...urls })).toEqual({
    ok: false,
    error: { code: "not_found" },
  });
  expect(s.payments.customers).toEqual([]);
  expect(s.payments.checkouts).toEqual([]);
});

// fails if: a paid invoice does not put the workspace on its plan for the invoice's period, or grants other than
// the plan's credits until the period ends (issue #1333)
it("a paid invoice puts the workspace on its plan for the invoice's period and grants the cycle's credits", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  paidInvoice(s, "cus_fake_1", { invoiceId: "in_1", plan: "growth" });

  expect(await receivePaymentEvent(s.deps, paid("in_1"))).toEqual({
    result: "applied",
    entries: { grant: 1 },
    statusChange: { from: null, to: "active" },
  });

  expect(await stateOf(s, owner.auth)).toEqual({
    plan: ["growth", "active", "2027-01-10T08:59:00.000Z", "2027-02-10T08:59:00.000Z"],
    changedBy: ["provider:stripe"],
    available: 40_000_000,
    grants: [["plan_monthly", 40_000_000, "2027-02-10T08:59:00.000Z", "provider:stripe"]],
  });
});

// fails if: the same invoice told again, or by the checkout and the invoice events, even at once, grants twice
it("the same invoice told twice, or by the checkout and the invoice at once, grants once", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  paidInvoice(s, "cus_fake_1", { invoiceId: "in_1" });

  const results = await Promise.all([
    receivePaymentEvent(s.deps, { kind: "checkout_completed", eventId: "evt_checkout", invoiceId: "in_1" }),
    receivePaymentEvent(s.deps, paid("in_1")),
  ]);
  const again = await receivePaymentEvent(s.deps, paid("in_1", "evt_retry"));

  expect(results.map((r) => r.result).sort()).toEqual(["applied", "duplicate"]);
  expect(again).toEqual({ result: "duplicate", entries: {}, statusChange: null });
  expect(await stateOf(s, owner.auth)).toMatchObject({
    changedBy: ["provider:stripe"],
    available: 10_000_000,
    grants: [["plan_monthly", 10_000_000, "2027-02-10T08:59:00.000Z", "provider:stripe"]],
  });
});

// fails if: the operator setting the plan a paid invoice started, within its cycle, grants the cycle again (review of
// #1333)
it("the operator setting the plan a paid invoice started grants nothing more in that cycle", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  paidInvoice(s, "cus_fake_1", { invoiceId: "in_1" });
  await receivePaymentEvent(s.deps, paid("in_1"));

  const set = await setWorkspacePlan(s.deps, owner.auth, { plan: "starter", actor: "operator:gabriel" });

  expect(set).toMatchObject({ ok: true, value: { changed: false, grantedMillicredits: 0 } });
  expect(await stateOf(s, owner.auth)).toMatchObject({ changedBy: ["provider:stripe"], available: 10_000_000 });
});

// fails if: an older invoice arriving late moves the plan back to its cycle, or grants twice
it("an older invoice arriving late does not move the plan back", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  paidInvoice(s, "cus_fake_1", { invoiceId: "in_new", plan: "scale" });
  paidInvoice(s, "cus_fake_1", {
    invoiceId: "in_old",
    plan: "starter",
    periodStart: new Date("2026-12-20T00:00:00.000Z"),
    periodEnd: new Date("2027-01-20T00:00:00.000Z"),
  });

  await receivePaymentEvent(s.deps, paid("in_new"));
  expect(await receivePaymentEvent(s.deps, paid("in_old"))).toEqual({
    result: "applied",
    entries: { grant: 1 },
    statusChange: null,
  });
  await receivePaymentEvent(s.deps, paid("in_old", "evt_again"));

  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["scale", "active", "2027-01-10T08:59:00.000Z", "2027-02-10T08:59:00.000Z"],
    changedBy: ["provider:stripe"],
    available: 135_000_000,
  });
});

// fails if: a renewal's invoice does not start the next cycle with its own credits
it("the next period's invoice starts a new cycle with its credits", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  await setWorkspacePlan(s.deps, owner.auth, { plan: "starter", actor: "operator:gabriel" });
  s.moveTo(new Date("2027-01-11T00:00:05.000Z"));
  paidInvoice(s, "cus_fake_1", {
    invoiceId: "in_next",
    periodStart: new Date("2027-01-11T00:00:00.000Z"),
    periodEnd: new Date("2027-02-11T00:00:00.000Z"),
  });

  await receivePaymentEvent(s.deps, paid("in_next"));

  expect(await stateOf(s, owner.auth)).toMatchObject({
    plan: ["starter", "active", "2027-01-11T00:00:00.000Z", "2027-02-11T00:00:00.000Z"],
    changedBy: ["operator:gabriel", "provider:stripe"],
    available: 20_000_000,
  });
});

// fails if: an invoice of one workspace's customer touches another workspace (issue #1333)
it("an invoice reaches only the workspace of its customer", async () => {
  const s = setup();
  const acme = await checkedOut(s);
  const globex = await checkedOut(s, linus, "Globex");
  paidInvoice(s, "cus_fake_2", { invoiceId: "in_globex" });

  await receivePaymentEvent(s.deps, paid("in_globex"));

  expect(await stateOf(s, acme.auth)).toEqual({
    plan: ["internal", "active", undefined, undefined],
    changedBy: [],
    available: 0,
    grants: [],
  });
  expect(await stateOf(s, globex.auth)).toMatchObject({ available: 10_000_000 });
});

// fails if: an unpaid invoice, a price that is not a plan's, a customer that is not ours, a checkout without an
// invoice, an invoice the provider does not have or an event of another kind changes anything
it("what is not a paid invoice of our plan and customer changes nothing", async () => {
  const s = setup();
  const owner = await checkedOut(s);
  paidInvoice(s, "cus_fake_1", { invoiceId: "in_open", paid: false });
  paidInvoice(s, "cus_fake_1", { invoiceId: "in_other_price", plan: null });
  paidInvoice(s, "cus_stranger", { invoiceId: "in_stranger" });

  const results = [
    await receivePaymentEvent(s.deps, paid("in_open")),
    await receivePaymentEvent(s.deps, paid("in_other_price")),
    await receivePaymentEvent(s.deps, paid("in_stranger")),
    await receivePaymentEvent(s.deps, paid("in_missing")),
    await receivePaymentEvent(s.deps, { kind: "checkout_completed", eventId: "evt_c", invoiceId: null }),
    await receivePaymentEvent(s.deps, { kind: "ignored", eventId: "evt_x", type: "customer.created" }),
  ];

  expect(results.map((r) => r.result)).toEqual([
    "not_paid",
    "unknown_price",
    "unknown_customer",
    "unknown_invoice",
    "no_invoice",
    "ignored",
  ]);
  expect(await stateOf(s, owner.auth)).toMatchObject({ plan: ["internal", "active", undefined, undefined] });
  const notApplied = s.deps.logger.lines.filter((line) => line.msg === "payment event not applied");
  expect(notApplied.at(-1)).toMatchObject({ eventId: "evt_x", result: "ignored", type: "customer.created" });
});
