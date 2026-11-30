import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { takeStorageSnapshots } from "../storage/index.ts";
import { getBillingOverview } from "./billing-overview.ts";
import { adjustCredits, grantCredits } from "./credit-ledger.ts";
import { startPlanCheckout } from "./payments.ts";
import { startTrialIn } from "./trial.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

// #1340: Manage → Billing, the Owner's view of the plan, the credits and the storage.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const NOW = new Date("2027-01-10T09:00:00.000Z");
const GB = 1_000_000_000;
const byOperator = { actor: "operator:test" };

// fails if: a workspace never set a plan reads as anything but the internal plan, without cycle, credits nor limits
it("a workspace without a plan reads as the internal plan, with no credits and no limit", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const { auth } = await ownerOfNewWorkspace(deps, ada);

  expect(await getBillingOverview(deps, auth)).toEqual({
    ok: true,
    value: {
      plan: "internal",
      status: "active",
      cycleStartedAt: null,
      cycleEndsAt: null,
      pastDueSince: null,
      credits: {
        availableMillicredits: 0,
        reservedMillicredits: 0,
        cycleGrantedMillicredits: 0,
        cycleUsedMillicredits: 0,
        coversNewRun: true,
      },
      grants: [],
      storage: { storedFileBytes: 0, storedFileBytesLimit: null, indexedChunks: 0, indexedChunksLimit: null },
      canManagePayments: true,
      payments: null,
    },
  });
});

// fails if: the balance is not the ledger's, the used credits are not what the grants in force gave less their rest,
// an expired grant still counts, or the storage is not measured against the plan's limits
it("an Owner on a plan sees the cycle, the balance, the grants in force and the storage against the limits", async () => {
  let now = NOW;
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  deps.librarySources.addAttachment(auth.workspaceId, 7);
  await takeStorageSnapshots(deps);
  await grantCredits(deps, auth, {
    kind: "top_up",
    amountMillicredits: 4_000,
    expiresAt: new Date("2027-01-12T00:00:00.000Z"),
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "gone-soon",
  });
  await setWorkspacePlan(deps, auth, { plan: "starter", ...byOperator });
  await adjustCredits(deps, auth, {
    amountMillicredits: -1_500,
    reason: "test",
    actor: "operator:test",
    idempotencyKey: "spent",
  });
  now = new Date("2027-01-20T09:00:00.000Z"); // the top-up expired

  const overview = await getBillingOverview(deps, auth);

  expect(overview).toEqual({
    ok: true,
    value: {
      plan: "starter",
      status: "active",
      cycleStartedAt: NOW,
      cycleEndsAt: new Date("2027-02-10T09:00:00.000Z"),
      pastDueSince: null,
      // The adjustment took the top-up first (it expires first); the projection still counts it until the sweep.
      credits: {
        availableMillicredits: 10_002_500,
        reservedMillicredits: 0,
        cycleGrantedMillicredits: 10_000_000,
        cycleUsedMillicredits: 0,
        coversNewRun: true,
      },
      grants: [
        {
          kind: "plan_monthly",
          amountMillicredits: 10_000_000,
          remainingMillicredits: 10_000_000,
          expiresAt: new Date("2027-02-10T09:00:00.000Z"),
        },
      ],
      storage: { storedFileBytes: 7, storedFileBytesLimit: 10 * GB, indexedChunks: 0, indexedChunksLimit: 100_000 },
      canManagePayments: true,
      payments: null,
    },
  });
});

// fails if: the cycle's pool leaves out a debit taken from the plan's grant, or counts a top-up as part of it
it("the credits spent from the plan's grant show as used of the cycle, and a top-up stays out of the pool", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  await setWorkspacePlan(deps, auth, { plan: "starter", ...byOperator });
  await adjustCredits(deps, auth, {
    amountMillicredits: -2_500_000,
    reason: "test",
    actor: "operator:test",
    idempotencyKey: "spent",
  });
  await grantCredits(deps, auth, {
    kind: "top_up",
    amountMillicredits: 500_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "top-up",
  });

  const overview = await getBillingOverview(deps, auth);

  expect(overview.ok && overview.value.credits).toEqual({
    availableMillicredits: 8_000_000,
    reservedMillicredits: 0,
    cycleGrantedMillicredits: 10_000_000,
    cycleUsedMillicredits: 2_500_000,
    coversNewRun: true,
  });
  expect(overview.ok && overview.value.grants.map((grant) => [grant.kind, grant.remainingMillicredits])).toEqual([
    ["plan_monthly", 7_500_000],
    ["top_up", 500_000],
  ]);
});

// fails if: a promotion the operator granted counts in the cycle's pool, whether it expires with the cycle or never,
// or a workspace without a cycle shows a pool
it("a promotion granted apart stays out of the cycle's pool, with a cycle or without one", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await setWorkspacePlan(deps, acme.auth, { plan: "starter", ...byOperator });
  const promotion = (expiresAt: Date | null) => ({
    kind: "promotional" as const,
    amountMillicredits: 700_000,
    expiresAt,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "promotion",
  });
  await grantCredits(deps, acme.auth, promotion(new Date("2027-02-10T09:00:00.000Z")));
  await grantCredits(deps, globex.auth, promotion(null));

  const withCycle = await getBillingOverview(deps, acme.auth);
  const withoutCycle = await getBillingOverview(deps, globex.auth);

  expect(withCycle.ok && withCycle.value.credits.cycleGrantedMillicredits).toBe(10_000_000);
  expect(withoutCycle.ok && withoutCycle.value.credits).toEqual({
    availableMillicredits: 700_000,
    reservedMillicredits: 0,
    cycleGrantedMillicredits: 0,
    cycleUsedMillicredits: 0,
    coversNewRun: true,
  });
});

// fails if: with a payment provider, the plans it sells, whether the workspace has a customer, or the plan of its live
// subscription are not told; a customer kept from a checkout left halfway must not read as a subscription
it("with a payment provider, the Owner is told the plans sold, the customer and the live subscription's plan", async () => {
  const payments = new FakePaymentProvider();
  const deps = makeTestDeps({ clock: { now: () => NOW }, payments });
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const plans = [
    { plan: "starter", monthlyPriceUsdCents: 10_000, credits: 10_000 },
    { plan: "growth", monthlyPriceUsdCents: 35_000, credits: 40_000 },
    { plan: "scale", monthlyPriceUsdCents: 100_000, credits: 125_000 },
  ];

  const before = await getBillingOverview(deps, auth);
  await startPlanCheckout(deps, auth, {
    plan: "starter",
    returnTo: "billing",
    sessionId: "session-of-the-test",
    returnUrls: () => ({ successUrl: "http://web.test/s", cancelUrl: "http://web.test/c" }),
  });
  const abandoned = await getBillingOverview(deps, auth);
  payments.subscriptions.set("sub_1", {
    subscriptionId: "sub_1",
    customerId: "cus_fake_1",
    plan: "growth",
    live: true,
    endedAt: null,
  });
  const subscribed = await getBillingOverview(deps, auth);

  expect(before.ok && before.value.payments).toEqual({
    customer: false,
    subscribedPlan: null,
    autoTopUpHeld: false,
    plans,
  });
  expect(abandoned.ok && abandoned.value.payments).toEqual({
    customer: true,
    subscribedPlan: null,
    autoTopUpHeld: false,
    plans,
  });
  expect(subscribed.ok && subscribed.value.payments).toEqual({
    customer: true,
    subscribedPlan: "growth",
    autoTopUpHeld: false,
    plans,
  });
});

// fails if: a member reads billing, a Manager is refused it or gets the payment data, or a workspace reads another's
// balance (#1378)
it("an Owner and a Manager read billing, the payment data only the Owner, and each workspace only its own", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW }, payments: new FakePaymentProvider() });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await setWorkspacePlan(deps, acme.auth, { plan: "starter", ...byOperator });
  const manager = await personIn(deps, acme.auth.workspaceId, bea, "manager");
  const member = await personIn(deps, acme.auth.workspaceId, cid, "member");

  const owners = await getBillingOverview(deps, acme.auth);
  const managers = await getBillingOverview(deps, manager.auth);
  expect(owners.ok && [owners.value.canManagePayments, owners.value.payments?.customer]).toEqual([true, false]);
  expect(managers.ok && [managers.value.plan, managers.value.credits.cycleGrantedMillicredits]).toEqual([
    "starter",
    10_000_000,
  ]);
  expect(managers.ok && [managers.value.canManagePayments, managers.value.payments]).toEqual([false, null]);
  expect(await getBillingOverview(deps, member.auth)).toEqual({ ok: false, error: { code: "not_found" } });
  const other = await getBillingOverview(deps, globex.auth);
  expect(other.ok && [other.value.plan, other.value.credits.availableMillicredits, other.value.grants]).toEqual([
    "internal",
    0,
    [],
  ]);
});

// fails if: Billing tells the Owner a new Run would start when the admission would refuse it: credits below the Run's
// reservation, or a grant past its expiry the sweep has not reached; or says so in shadow (#1352, ADR-0157)
it("whether the credits cover a new Run follows the admission: the reservation, the expiry and the switch", async () => {
  let now = NOW;
  const on = makeTestDeps({
    clock: { now: () => now },
    billing: { enforcement: "on", runReserveMillicredits: 5_000 },
  });
  const { auth } = await ownerOfNewWorkspace(on, ada);
  await setWorkspacePlan(on, auth, { plan: "trial", ...byOperator });
  const covers = async (deps = on) => {
    const read = await getBillingOverview(deps, auth);
    if (!read.ok) throw new Error(read.error.code);
    return read.value.credits.coversNewRun;
  };
  const spend = (amount: number, key: string) =>
    adjustCredits(on, auth, {
      idempotencyKey: key,
      amountMillicredits: -amount,
      actor: "operator:test",
      reason: "spent",
    });

  expect(await covers()).toBe(true);
  await spend(1_995_000, "a");
  expect(await covers()).toBe(true);
  await spend(1, "b");
  expect(await covers()).toBe(false);
  expect(await covers(makeTestDeps({ clock: { now: () => now } }))).toBe(true);

  const fresh = await ownerOfNewWorkspace(on, linus, "Globex");
  await setWorkspacePlan(on, fresh.auth, { plan: "trial", ...byOperator });
  now = new Date("2027-02-09T09:00:00.000Z");
  const read = await getBillingOverview(on, fresh.auth);
  expect(read.ok && [read.value.credits.availableMillicredits, read.value.credits.coversNewRun]).toEqual([
    2_000_000,
    false,
  ]);
});

// fails if: the Trial's promotional grant (ADR-0157) is left out of the cycle's pool
it("on the Trial, the cycle's pool is the Trial's promotional credits", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  await deps.db.transaction((tx) => startTrialIn(tx, deps, auth));

  const overview = await getBillingOverview(deps, auth);

  expect(overview.ok && overview.value.credits).toMatchObject({
    cycleGrantedMillicredits: 2_000_000,
    cycleUsedMillicredits: 0,
  });
});
