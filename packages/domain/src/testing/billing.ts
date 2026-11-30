import { receivePaymentEvent, startPlanCheckout } from "../modules/billing/payments.ts";
import { debitUsage } from "../modules/billing/usage-debits.ts";
import { holdOverduePlans } from "../modules/billing/workspace-plan.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";
import { FakePaymentProvider } from "./fakes/payment-provider.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ADR-0152: `owner`'s workspace on Starter, paid for the cycle around `deps.clock` (its 10,000 credits granted, valid
 * until 29 days from now), then the payment of that cycle failed: the plan is `past_due`, its grace started now.
 * `deps` must have a `FakePaymentProvider` as `payments`.
 */
export async function pastDuePlanWithCredits(deps: TestDeps, owner: AuthContext): Promise<void> {
  const payments = deps.payments;
  if (!(payments instanceof FakePaymentProvider)) throw new Error("heldPlanWithCredits needs a FakePaymentProvider");
  const started = await startPlanCheckout(deps, owner, {
    plan: "starter",
    returnTo: "billing",
    sessionId: "session-of-the-test",
    returnUrls: () => ({ successUrl: "http://web.test/ok", cancelUrl: "http://web.test/cancel" }),
  });
  if (!started.ok) throw new Error(started.error.code);
  const customerId = payments.customers.at(-1)?.customerId;
  if (customerId === undefined) throw new Error("the checkout made no customer");
  const now = deps.clock.now().getTime();
  const period = { periodStart: new Date(now - DAY_MS), periodEnd: new Date(now + 29 * DAY_MS) };
  const cycle = { customerId, reason: "cycle" as const, fromPlan: null, plan: "starter" as const, ...period };
  const paidId = `in_paid_${customerId}`;
  const openId = `in_open_${customerId}`;
  payments.invoices.set(paidId, { invoiceId: paidId, paid: true, ...cycle });
  payments.invoices.set(openId, { invoiceId: openId, paid: false, ...cycle });
  await receivePaymentEvent(deps, { kind: "invoice_paid", eventId: `evt_${paidId}`, invoiceId: paidId });
  const failed = await receivePaymentEvent(deps, {
    kind: "payment_failed",
    eventId: `evt_${openId}`,
    invoiceId: openId,
  });
  if (failed.statusChange?.to !== "past_due") throw new Error("the failed payment did not put the plan past due");
}

/** ADR-0152: as `pastDuePlanWithCredits`, and the grace is over: the plan is `held`, with credits left to spend. */
export async function heldPlanWithCredits(deps: TestDeps, owner: AuthContext): Promise<void> {
  await pastDuePlanWithCredits(deps, owner);
  const held = await holdOverduePlans(deps, { graceMs: 0 });
  if (held.statusChanges.length === 0) throw new Error("the plan was not held");
}

let spentCount = 0;
/**
 * #1370: spends `millicredits` of the workspace now, as a call to the model outside a Run does (at a multiplier of 1):
 * one applied debit with the switch on and a plan of its own.
 */
export async function spendCredits(deps: TestDeps, auth: AuthContext, millicredits: number): Promise<void> {
  spentCount += 1;
  await debitUsage(deps, auth, {
    usageKey: `test:spend:${spentCount}`,
    runId: null,
    multiplier: 1,
    usage: { known: true, costMicroUsd: millicredits * 10, billingPath: "api" },
    log: { call: spentCount },
  });
}
