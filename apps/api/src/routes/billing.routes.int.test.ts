import {
  AgentCreditCapsResponse,
  BillingOverviewResponse,
  BillingPortalResponse,
  CreditWarningResponse,
  PlanChangeResponse,
  PlanCheckoutResponse,
  Problem,
  SpendPauseResponse,
  toPublicId,
} from "@agora/contracts";
import {
  adjustCredits,
  createAgent,
  findCreditBalance,
  findWorkspacePlan,
  pauseFastSpenders,
  setWorkspacePlan,
} from "@agora/domain";
import {
  anotherSessionOf,
  FAKE_PAYMENT_SIGNATURE,
  FakePaymentProvider,
  makeTestDeps,
  ownerOfNewWorkspace,
  personIn,
  spendCredits,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0150 (#1333): an Owner's checkout of a paid plan, the browser's return, and the payment provider's webhook that
// puts the workspace on the plan and grants the cycle's credits once. ADR-0152 (#1335): the Owner's portal and plan
// change, a failed payment and an event ahead of its cycle.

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

const checkout = ({ app }: Setup, headers: Headers, plan: string, returnTo?: string) =>
  app.request("/billing/checkout", {
    method: "POST",
    headers: asJson(headers),
    body: JSON.stringify(returnTo === undefined ? { plan } : { plan, returnTo }),
  });

/** #1412 (ADR-0172): the browser coming back from the provider by the address the checkout gave it. */
const comeBack = ({ app }: Setup, headers: Headers, url: string, outcome: "success" | "canceled" = "success") => {
  const back = new URL(url);
  back.searchParams.set("outcome", outcome);
  return app.request(`${back.pathname.replace(/^\/api/, "")}${back.search}`, { headers });
};

const lastReturnUrl = ({ payments }: Setup) => payments.checkouts.at(-1)?.successUrl ?? "";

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
    fromPlan: null,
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
      successUrl: expect.stringMatching(
        /^http:\/\/web\.test\/api\/billing\/checkout\/return\?outcome=success&ref=[\w-]{22}$/,
      ),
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

// fails if: the browser's return is not sent on to where the checkout was opened, with how it ended (#1412)
it("the browser coming back from the provider goes on to where the checkout was opened", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  await checkout(s, owner.headers, "starter");
  const toBilling = await comeBack(s, owner.headers, lastReturnUrl(s), "canceled");
  await checkout(s, owner.headers, "growth", "onboarding");
  const toFirstRun = await comeBack(s, owner.headers, lastReturnUrl(s));
  await checkout(s, owner.headers, "growth", "onboarding");
  const canceled = await comeBack(s, owner.headers, lastReturnUrl(s), "canceled");

  expect([toBilling.status, toFirstRun.status, canceled.status]).toEqual([303, 303, 303]);
  expect(toBilling.headers.get("location")).toBe("http://web.test/manage/billing?checkout=canceled");
  expect(toFirstRun.headers.get("location")).toBe("http://web.test/?checkout=success");
  expect(canceled.headers.get("location")).toBe("http://web.test/?checkout=canceled");
});

// fails if: a return reaches a checkout's destination from another session, person or workspace, a second time or
// without the reference the server gave; a refused return spends the reference; or the browser picks the destination
// (#1412, ADR-0172)
it("a return counts only once, for the session, person and workspace that opened the checkout", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  const otherBrowser = await anotherSessionOf(s.deps, owner);
  const coOwner = await personIn(s.deps, owner.auth.workspaceId, grace, "owner");
  const outsider = await ownerOfNewWorkspace(s.deps, linus, "Globex");

  await checkout(s, owner.headers, "growth", "onboarding");
  const url = lastReturnUrl(s);
  const refused = await Promise.all(
    [otherBrowser, coOwner, outsider].map((person) => comeBack(s, person.headers, url)),
  );
  const once = await comeBack(s, owner.headers, url);
  const twice = await comeBack(s, owner.headers, url);
  const noRef = await s.app.request("/billing/checkout/return?outcome=success", { headers: owner.headers });
  const chosen = await s.app.request("/billing/checkout/return?outcome=success&to=https://evil.test", {
    headers: owner.headers,
  });

  expect([...refused, twice, noRef].map((res) => [res.status, res.headers.get("location")])).toEqual([
    [303, "http://web.test/"],
    [303, "http://web.test/"],
    [303, "http://web.test/"],
    [303, "http://web.test/"],
    [303, "http://web.test/"],
  ]);
  expect(once.headers.get("location")).toBe("http://web.test/?checkout=success");
  expect(chosen.status).toBe(400);
});

// fails if: a destination outside the closed list reaches the provider
it("refuses a checkout return the server does not know", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);

  const refused = await checkout(s, owner.headers, "growth", "https://evil.test");

  expect(refused.status).toBe(400);
  expect(s.payments.checkouts).toEqual([]);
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

const post = ({ app }: Setup, path: string, headers: Headers, body?: unknown) =>
  app.request(path, {
    method: "POST",
    headers: asJson(headers),
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

/** The Owner of a workspace that checked out and has a live Starter subscription `sub_1` at the provider. */
async function subscribed(s: Setup) {
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  await checkout(s, owner.headers, "starter");
  s.payments.subscriptions.set("sub_1", {
    subscriptionId: "sub_1",
    customerId: "cus_fake_1",
    plan: "starter",
    live: true,
    endedAt: null,
  });
  return owner;
}

// fails if: the Owner's portal does not come back to the web, or the plan change does not reach the subscription
// (ADR-0152)
it("an Owner opens the portal and changes the paid plan", async () => {
  const s = setup();
  const owner = await subscribed(s);

  expect(await expectJson(await post(s, "/billing/portal", owner.headers), 200, BillingPortalResponse)).toEqual({
    url: "https://portal.fake/p/1",
  });
  expect(s.payments.portals).toEqual([{ customerId: "cus_fake_1", returnUrl: "http://web.test/manage/billing" }]);
  expect(
    await expectJson(await post(s, "/billing/plan", owner.headers, { plan: "scale" }), 200, PlanChangeResponse),
  ).toEqual({ when: "now" });
  expect(s.payments.planChanges.map(({ plan, when }) => [plan, when])).toEqual([["scale", "now"]]);
});

// fails if: a Manager or a member opens the portal or changes the plan, or can tell the routes exist (issue #1335)
it("a Manager and a member get 404 from the portal and the plan change", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(s.deps, owner.auth.workspaceId, bob, "member");

  for (const person of [manager, member]) {
    expect((await expectJson(await post(s, "/billing/portal", person.headers), 404, Problem)).code).toBe("not_found");
    const plan = await post(s, "/billing/plan", person.headers, { plan: "growth" });
    expect((await expectJson(plan, 404, Problem)).code).toBe("not_found");
  }
  expect([s.payments.portals, s.payments.planChanges]).toEqual([[], []]);
});

// fails if: an Owner without a subscription is sent to a portal of nobody's, or another workspace's subscription is
// changed (issue #1335)
it("an Owner of another workspace, without a subscription, gets 409 and touches nothing", async () => {
  const s = setup();
  await subscribed(s);
  const outsider = await ownerOfNewWorkspace(s.deps, linus, "Globex");

  for (const path of ["/billing/portal", "/billing/plan"]) {
    const refused = await expectJson(
      await post(s, path, outsider.headers, path.endsWith("plan") ? { plan: "growth" } : undefined),
      409,
      Problem,
    );
    expect(refused.code).toBe("subscription_required");
  }
  expect([s.payments.portals, s.payments.planChanges]).toEqual([[], []]);
});

// fails if: a failed payment's webhook is not applied, or a plan change of a cycle not opened yet is answered 200, so
// the provider would never tell it again (ADR-0152)
it("a failed payment puts the plan past due, and an event ahead of its cycle is answered 409 to be retried", async () => {
  const s = setup();
  const owner = await subscribed(s);
  const send = (event: Parameters<FakePaymentProvider["webhookBody"]>[0]) =>
    s.app.request("/internal/payments/webhooks", {
      method: "POST",
      headers: { "stripe-signature": FAKE_PAYMENT_SIGNATURE, "content-type": "application/json" },
      body: s.payments.webhookBody(event),
    });
  s.payments.invoices.set("in_up", {
    invoiceId: "in_up",
    customerId: "cus_fake_1",
    paid: true,
    reason: "plan_change",
    plan: "growth",
    fromPlan: "starter",
    // Half of the cycle left: half the difference between Growth and Starter.
    periodStart: new Date("2027-01-25T20:59:00.000Z"),
    periodEnd: new Date("2027-02-10T08:59:00.000Z"),
  });

  const early = await send({ kind: "invoice_paid", eventId: "evt_up", invoiceId: "in_up" });
  expect((await expectJson(early, 409, Problem)).code).toBe("payment_event_too_early");

  paid(s, "cus_fake_1", "in_1");
  expect((await webhook(s, "in_1")).status).toBe(200);
  expect((await send({ kind: "invoice_paid", eventId: "evt_up", invoiceId: "in_up" })).status).toBe(200);
  s.payments.invoices.set("in_2", {
    invoiceId: "in_2",
    customerId: "cus_fake_1",
    paid: false,
    reason: "cycle",
    fromPlan: null,
    plan: "growth",
    periodStart: new Date("2027-02-10T08:59:00.000Z"),
    periodEnd: new Date("2027-03-10T08:59:00.000Z"),
  });
  expect((await send({ kind: "payment_failed", eventId: "evt_fail", invoiceId: "in_2" })).status).toBe(200);

  expect(await stateOf(s, owner.auth.workspaceId)).toEqual({ plan: ["growth", "past_due"], available: 25_000_000 });
});

// fails if: Manage → Billing is not answered in the contract's shape, a member or another workspace's Owner reads it
// (#1340), or a Manager is refused it or gets the payment data (#1378)
it("an Owner and a Manager read Manage → Billing of their workspace, the payment data only the Owner", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  const other = await ownerOfNewWorkspace(s.deps, linus, "Globex");
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(s.deps, owner.auth.workspaceId, bob, "member");
  await checkout(s, owner.headers, "starter");
  paid(s, "cus_fake_1", "in_1");
  await webhook(s, "in_1");

  const read = await expectJson(
    await s.app.request("/billing", { headers: owner.headers }),
    200,
    BillingOverviewResponse,
  );
  const otherRead = await expectJson(
    await s.app.request("/billing", { headers: other.headers }),
    200,
    BillingOverviewResponse,
  );

  expect(read).toMatchObject({
    plan: "starter",
    status: "active",
    cycle: { startedAt: "2027-01-10T08:59:00.000Z", endsAt: "2027-02-10T08:59:00.000Z" },
    pastDueSince: null,
    credits: {
      availableMillicredits: 10_000_000,
      reservedMillicredits: 0,
      cycleGrantedMillicredits: 10_000_000,
      cycleUsedMillicredits: 0,
    },
    grants: [
      {
        kind: "plan_monthly",
        amountMillicredits: 10_000_000,
        remainingMillicredits: 10_000_000,
        expiresAt: "2027-02-10T08:59:00.000Z",
      },
    ],
    canManagePayments: true,
    payments: { customer: true },
  });
  expect(otherRead).toMatchObject({ plan: "internal", cycle: null, grants: [], payments: { customer: false } });
  const managerRead = await expectJson(
    await s.app.request("/billing", { headers: manager.headers }),
    200,
    BillingOverviewResponse,
  );
  expect(managerRead).toEqual({ ...read, canManagePayments: false, payments: null });
  const refused = await s.app.request("/billing", { headers: member.headers });
  expect((await expectJson(refused, 404, Problem)).code).toBe("not_found");
  expect((await s.app.request("/billing")).status).toBe(401);
});

// fails if: without a payment provider Manage → Billing is refused, instead of telling the Owner there is none
it("without a payment provider the Owner still reads Manage → Billing, with no payments", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);

  const read = await expectJson(
    await app.request("/billing", { headers: owner.headers }),
    200,
    BillingOverviewResponse,
  );

  expect(read.payments).toBeNull();
  expect(read.plan).toBe("internal");
});

// fails if: the band is not the share reached now, a member or another workspace reads it, or the answer leaves the
// contract (#1351, ADR-0160)
it("GET /billing/warning gives an Owner and a Manager the share of the pool reached now, and a member 404", async () => {
  const { deps, app } = setup();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const manager = await personIn(deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(deps, owner.auth.workspaceId, bob, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  await setWorkspacePlan(deps, owner.auth, { plan: "starter", actor: "operator:test" });
  await adjustCredits(deps, owner.auth, {
    amountMillicredits: -8_000_000,
    reason: "test",
    actor: "operator:test",
    idempotencyKey: "spent",
  });

  const warning = (headers: Headers) => app.request("/billing/warning", { headers });
  expect(await expectJson(await warning(owner.headers), 200, CreditWarningResponse)).toEqual({ threshold: 80 });
  expect(await expectJson(await warning(manager.headers), 200, CreditWarningResponse)).toEqual({ threshold: 80 });
  expect(await expectJson(await warning(outsider.headers), 200, CreditWarningResponse)).toEqual({ threshold: null });
  const refused = await warning(member.headers);
  expect(refused.status).toBe(404);
  expect(Problem.parse(await refused.json()).code).toBe("not_found");
});

// fails if: a member reads or sets an agent's caps, a Manager cannot (#1378), a cap reaches another workspace's agent, a
// cap of zero credits is accepted, or what was set is not what is read (#1369, ADR-0164)
it("an Owner and a Manager set and read an agent's credit caps; a member and another workspace get 404", async () => {
  const s = setup();
  const owner = await ownerOfNewWorkspace(s.deps, ada);
  const other = await ownerOfNewWorkspace(s.deps, linus, "Globex");
  const manager = await personIn(s.deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(s.deps, owner.auth.workspaceId, bob, "member");
  const atlas = await createAgent(s.deps, owner.auth, {
    name: "Atlas",
    description: "Summarizes the Room",
    instructions: "Answer in one sentence.",
    model: "test-small",
  });
  if (!atlas.ok) throw new Error(atlas.error.code);
  const agentId = toPublicId("agent", atlas.value.id);
  const put = (headers: Headers, body: unknown, id = agentId) =>
    s.app.request(`/billing/agent-caps/${id}`, { method: "PUT", headers: asJson(headers), body: JSON.stringify(body) });
  const cap = { mode: "hard", dailyCredits: 50, cycleCredits: null };

  expect((await put(manager.headers, { ...cap, dailyCredits: 1 })).status).toBe(204);
  expect((await put(owner.headers, cap)).status).toBe(204);
  await expectJson(await put(member.headers, { ...cap, dailyCredits: 1 }), 404, Problem);
  await expectJson(await s.app.request("/billing/agent-caps", { headers: member.headers }), 404, Problem);
  await expectJson(await put(other.headers, { ...cap, dailyCredits: 1 }), 404, Problem);
  expect(
    await expectJson(
      await s.app.request("/billing/agent-caps", { headers: other.headers }),
      200,
      AgentCreditCapsResponse,
    ),
  ).toEqual({ agents: [] });
  await expectJson(await put(owner.headers, { ...cap, dailyCredits: 0 }), 400, Problem);

  expect(
    await expectJson(
      await s.app.request("/billing/agent-caps", { headers: owner.headers }),
      200,
      AgentCreditCapsResponse,
    ),
  ).toEqual({
    agents: [
      {
        agentId,
        name: "Atlas",
        cap: { mode: "hard", dailyCredits: 50, cycleCredits: null },
        spentTodayCredits: 0,
        spentInCycleCredits: 0,
      },
    ],
  });
  expect(
    await expectJson(
      await s.app.request("/billing/agent-caps", { headers: manager.headers }),
      200,
      AgentCreditCapsResponse,
    ),
  ).toEqual(
    await expectJson(
      await s.app.request("/billing/agent-caps", { headers: owner.headers }),
      200,
      AgentCreditCapsResponse,
    ),
  );
});

// fails if: the pause is not shown to the Owner or a Manager (#1378), a Manager releases it, a member sees or releases
// it, another workspace's Owner releases it, or the Owner's release does not end it (#1370, ADR-0165)
it("an Owner and a Manager see the Routines paused for spending fast; only the Owner resumes them", async () => {
  const payments = new FakePaymentProvider();
  const deps = makeTestDeps({
    clock: { now: () => NOW },
    payments,
    billing: { enforcement: "on", runReserveMillicredits: 5_000 },
  });
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, linus, "Globex");
  const manager = await personIn(deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(deps, owner.auth.workspaceId, bob, "member");
  await setWorkspacePlan(deps, owner.auth, { plan: "starter", actor: "operator:test" });
  await spendCredits(deps, owner.auth, 2_500_000);
  await pauseFastSpenders(deps, { poolPercent: 20 });
  const read = (headers: Headers) => app.request("/billing/spend-pause", { headers });
  const release = (headers: Headers) => app.request("/billing/spend-pause/release", { method: "POST", headers });

  await expectJson(await read(member.headers), 404, Problem);
  await expectJson(await release(member.headers), 404, Problem);
  await expectJson(await release(manager.headers), 404, Problem);
  expect(await expectJson(await read(manager.headers), 200, SpendPauseResponse)).toEqual({
    pause: { pausedAt: NOW.toISOString(), spentCredits: 2_500, poolCredits: 10_000 },
  });
  expect(await expectJson(await read(other.headers), 200, SpendPauseResponse)).toEqual({ pause: null });
  expect((await release(other.headers)).status).toBe(204);
  expect(await expectJson(await read(owner.headers), 200, SpendPauseResponse)).toEqual({
    pause: { pausedAt: NOW.toISOString(), spentCredits: 2_500, poolCredits: 10_000 },
  });

  expect((await release(owner.headers)).status).toBe(204);
  expect(await expectJson(await read(owner.headers), 200, SpendPauseResponse)).toEqual({ pause: null });
});
