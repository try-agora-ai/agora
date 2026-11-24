import { AutoTopUpResponse, Problem, TopUpCheckoutResponse } from "@agora/contracts";
import { findCreditBalance } from "@agora/domain";
import {
  FAKE_PAYMENT_SIGNATURE,
  FakePaymentProvider,
  makeTestDeps,
  ownerOfNewWorkspace,
  personIn,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0161 (#1353): an Owner buys a top-up pack at the provider's checkout, granted by the paid invoice's webhook, and
// sets the automatic top-up.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const NOW = new Date("2027-01-10T09:00:00.000Z");

function setup() {
  const payments = new FakePaymentProvider();
  const deps = makeTestDeps({ clock: { now: () => NOW }, payments });
  return { deps, payments, app: createApp(deps) };
}
type Setup = ReturnType<typeof setup>;

const asJson = (headers: Headers) => {
  const json = new Headers(headers);
  json.set("content-type", "application/json");
  return json;
};

const send = ({ app }: Setup, headers: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: asJson(headers),
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

/** An Owner whose workspace paid Starter at the checkout: it has a customer at the provider. */
async function subscribed(s: Setup, person = ada) {
  const owner = await ownerOfNewWorkspace(s.deps, person, person.name);
  await send(s, owner.headers, "POST", "/billing/checkout", { plan: "starter" });
  const customerId = s.payments.checkouts.at(-1)?.customerId;
  if (customerId === undefined) throw new Error("the checkout made no customer");
  s.payments.invoices.set("in_cycle", {
    invoiceId: "in_cycle",
    customerId,
    paid: true,
    reason: "cycle",
    fromPlan: null,
    plan: "starter",
    periodStart: new Date("2027-01-10T08:59:00.000Z"),
    periodEnd: new Date("2027-02-10T08:59:00.000Z"),
  });
  await webhook(s, "in_cycle");
  return { ...owner, customerId };
}

const webhook = ({ app, payments }: Setup, invoiceId: string) =>
  app.request("/internal/payments/webhooks", {
    method: "POST",
    headers: { "stripe-signature": FAKE_PAYMENT_SIGNATURE, "content-type": "application/json" },
    body: payments.webhookBody({ kind: "invoice_paid", eventId: `evt_${invoiceId}`, invoiceId }),
  });

const rule = { thresholdCredits: 5_000, packCredits: 10_000, monthlyLimitCredits: 20_000 };

// fails if: the Owner's pack checkout does not open at the plan's price, or the paid invoice's webhook does not grant
// the pack once
it("an Owner buys a pack at the checkout, and its paid invoice's webhook grants it once", async () => {
  const s = setup();
  const owner = await subscribed(s);

  const opened = await expectJson(
    await send(s, owner.headers, "POST", "/billing/top-ups/checkout", { credits: 2_500 }),
    200,
    TopUpCheckoutResponse,
  );
  expect(opened).toEqual({ url: "https://checkout.fake/t/1" });
  expect(s.payments.topUpCheckouts).toEqual([{ customerId: owner.customerId, credits: 2_500, amountUsdCents: 2_500 }]);
  const before = (await findCreditBalance(s.deps, owner.auth))?.availableMillicredits ?? 0;
  s.payments.invoices.set("in_pack", {
    invoiceId: "in_pack",
    customerId: owner.customerId,
    paid: true,
    reason: "top_up",
    plan: null,
    fromPlan: null,
    periodStart: NOW,
    periodEnd: NOW,
    topUpCredits: 2_500,
  });

  expect((await webhook(s, "in_pack")).status).toBe(200);
  expect((await webhook(s, "in_pack")).status).toBe(200);

  expect((await findCreditBalance(s.deps, owner.auth))?.availableMillicredits).toBe(before + 2_500_000);
});

// fails if: a size the plan does not sell is not a 400, the Trial (no extra credit) is not told 409, or someone who is
// not the Owner learns the route exists
it("a pack the plan does not sell is refused, and only the Owner finds the routes", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const trial = await ownerOfNewWorkspace(s.deps, linus, "Globex");

  const odd = await expectJson(
    await send(s, owner.headers, "POST", "/billing/top-ups/checkout", { credits: 3_000 }),
    400,
    Problem,
  );
  const onTrial = await expectJson(
    await send(s, trial.headers, "POST", "/billing/top-ups/checkout", { credits: 2_500 }),
    409,
    Problem,
  );
  expect([odd.code, onTrial.code]).toEqual(["validation_failed", "top_up_unavailable"]);
  for (const [method, path, body] of [
    ["POST", "/billing/top-ups/checkout", { credits: 2_500 }],
    ["GET", "/billing/auto-top-up", undefined],
    ["PUT", "/billing/auto-top-up", rule],
    ["DELETE", "/billing/auto-top-up", undefined],
  ] as const) {
    const refused = await expectJson(await send(s, manager.headers, method, path, body), 404, Problem);
    expect(refused.code).toBe("not_found");
  }
  expect(s.payments.topUpCheckouts).toEqual([]);
});

// fails if: the Owner cannot set, read and remove the automatic top-up, or a workspace without a customer is not told
// to subscribe first
it("an Owner sets, reads and removes the automatic top-up", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const noCustomer = await ownerOfNewWorkspace(s.deps, linus, "Globex");

  const saved = await expectJson(
    await send(s, owner.headers, "PUT", "/billing/auto-top-up", rule),
    200,
    AutoTopUpResponse,
  );
  const read = await expectJson(await send(s, owner.headers, "GET", "/billing/auto-top-up"), 200, AutoTopUpResponse);
  const removed = await send(s, owner.headers, "DELETE", "/billing/auto-top-up");
  const after = await expectJson(await send(s, owner.headers, "GET", "/billing/auto-top-up"), 200, AutoTopUpResponse);
  const refused = await expectJson(
    await send(s, noCustomer.headers, "PUT", "/billing/auto-top-up", rule),
    409,
    Problem,
  );

  const expected = { autoTopUp: { ...rule, pausedReason: null, chargedThisMonthCredits: 0 } };
  expect([saved, read]).toEqual([expected, expected]);
  expect(removed.status).toBe(204);
  expect(after).toEqual({ autoTopUp: null });
  expect(refused.code).toBe("top_up_unavailable");
});
