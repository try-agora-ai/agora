import { PlanCheckoutResponse, Problem, toPublicId } from "@agora/contracts";
import { findCreditBalance, findWorkspacePlan } from "@agora/domain";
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

// ADR-0150 (#1333): an Owner's checkout of a paid plan, the browser's return, and the payment provider's webhook that
// puts the workspace on the plan and grants the cycle's credits once.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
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

const checkout = ({ app }: Setup, headers: Headers, plan: string) =>
  app.request("/billing/checkout", { method: "POST", headers: asJson(headers), body: JSON.stringify({ plan }) });

/** The provider's webhook telling that `invoiceId` was paid, signed with `signature`. */
const webhook = ({ app, payments }: Setup, invoiceId: string, signature = FAKE_PAYMENT_SIGNATURE) =>
  app.request("/internal/payments/webhooks", {
    method: "POST",
    headers: { "stripe-signature": signature, "content-type": "application/json" },
    body: payments.webhookBody({ kind: "invoice_paid", eventId: `evt_${invoiceId}`, invoiceId }),
  });

/** Starter paid by the workspace's customer, for a month from a minute before now. */
function paid({ payments }: Setup, customerId: string, invoiceId: string) {
  payments.invoices.set(invoiceId, {
    invoiceId,
    customerId,
    paid: true,
    reason: "cycle",
    plan: "starter",
    periodStart: new Date("2027-01-10T08:59:00.000Z"),
    periodEnd: new Date("2027-02-10T08:59:00.000Z"),
  });
}

async function stateOf({ deps }: Setup, workspaceId: string) {
  const plan = await findWorkspacePlan(deps, { workspaceId });
  const balance = await findCreditBalance(deps, { workspaceId });
  return { plan: plan && [plan.plan, plan.status], available: balance?.availableMillicredits };
}

// fails if: the Owner's checkout is not opened for the plan, with the provider sending the browser back to the API
it("an Owner opens the checkout of a paid plan and gets the provider's page", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  const opened = await expectJson(await checkout(s, owner.headers, "growth"), 200, PlanCheckoutResponse);

  expect(opened).toEqual({ url: "https://checkout.fake/c/1" });
  expect(s.payments.checkouts).toEqual([
    {
      customerId: "cus_fake_1",
      plan: "growth",
      workspaceRef: toPublicId("workspace", owner.auth.workspaceId),
      successUrl: "http://web.test/api/billing/checkout/return?outcome=success",
    },
  ]);
});

// fails if: a Manager or a member opens a checkout, or can tell the route exists (issue #1333)
it("a Manager and a member get 404 and open nothing", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(s.deps, owner.auth.workspaceId, bob, "member");

  for (const person of [manager, member]) {
    const refused = await expectJson(await checkout(s, person.headers, "starter"), 404, Problem);
    expect(refused.code).toBe("not_found");
  }
  expect(s.payments.customers).toEqual([]);
});

// fails if: a plan that is not sold by checkout (the trial, the contract's, the internal one) reaches the provider
it("refuses a plan that is not sold by checkout", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  for (const plan of ["trial", "enterprise", "internal"]) {
    expect((await checkout(s, owner.headers, plan)).status).toBe(400);
  }
  expect(s.payments.checkouts).toEqual([]);
});

// fails if: the browser's return is not sent on to the web with how the checkout ended
it("the browser coming back from the provider goes on to the web", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  const back = await s.app.request("/billing/checkout/return?outcome=canceled", { headers: owner.headers });

  expect(back.status).toBe(303);
  expect(back.headers.get("location")).toBe("http://web.test/manage/usage?checkout=canceled");
});

// fails if: a paid invoice's webhook does not activate the plan and grant once, or one repeated grants again
it("a signed webhook of a paid invoice activates the plan and grants once, however often it comes", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  await checkout(s, owner.headers, "starter");
  paid(s, "cus_fake_1", "in_1");

  expect((await webhook(s, "in_1")).status).toBe(200);
  expect((await webhook(s, "in_1")).status).toBe(200);

  expect(await stateOf(s, owner.auth.workspaceId)).toEqual({ plan: ["starter", "active"], available: 10_000_000 });
});

// fails if: a webhook with an invalid signature is read or changes anything (issue #1333)
it("a webhook with an invalid signature is refused with 400 and changes nothing", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  await checkout(s, owner.headers, "starter");
  paid(s, "cus_fake_1", "in_1");

  const refused = await expectJson(await webhook(s, "in_1", "forged"), 400, Problem);

  expect(refused.code).toBe("bad_request");
  expect(await stateOf(s, owner.auth.workspaceId)).toEqual({ plan: ["internal", "active"], available: 0 });
  expect(s.deps.logger.lines.some((line) => line.msg === "payment webhook refused")).toBe(true);
});

// fails if: one workspace's paid invoice touches another workspace (issue #1333)
it("a paid invoice reaches only its customer's workspace", async () => {
  const s = setup();
  const acme = await ownerOfNewWorkspace(s.deps, ada);
  const globex = await ownerOfNewWorkspace(s.deps, linus, "Globex");
  await checkout(s, acme.headers, "starter");
  await checkout(s, globex.headers, "starter");
  paid(s, "cus_fake_2", "in_globex");

  expect((await webhook(s, "in_globex")).status).toBe(200);

  expect(await stateOf(s, acme.auth.workspaceId)).toEqual({ plan: ["internal", "active"], available: 0 });
  expect(await stateOf(s, globex.auth.workspaceId)).toEqual({ plan: ["starter", "active"], available: 10_000_000 });
});

// fails if: a server without a payment provider answers its checkout or its webhook as if it had one
it("without a payment provider, the checkout and the webhook answer 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);

  const opened = await app.request("/billing/checkout", {
    method: "POST",
    headers: asJson(owner.headers),
    body: JSON.stringify({ plan: "starter" }),
  });
  const told = await app.request("/internal/payments/webhooks", { method: "POST", body: "{}" });

  expect([opened.status, told.status]).toEqual([404, 404]);
});
