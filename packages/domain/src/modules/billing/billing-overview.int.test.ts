import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { takeStorageSnapshots } from "../storage/index.ts";
import { getBillingOverview } from "./billing-overview.ts";
import { adjustCredits, grantCredits } from "./credit-ledger.ts";
import { startPlanCheckout } from "./payments.ts";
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
      credits: { availableMillicredits: 0, reservedMillicredits: 0, grantedMillicredits: 0, usedMillicredits: 0 },
      grants: [],
      storage: { storedFileBytes: 0, storedFileBytesLimit: null, indexedChunks: 0, indexedChunksLimit: null },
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
        grantedMillicredits: 10_000_000,
        usedMillicredits: 0,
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
      payments: null,
    },
  });
});

// fails if: the used credits leave out a debit taken from the plan's grant
it("the credits spent from the plan's grant show as used, and the rest is the balance", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  await setWorkspacePlan(deps, auth, { plan: "starter", ...byOperator });
  await adjustCredits(deps, auth, {
    amountMillicredits: -2_500_000,
    reason: "test",
    actor: "operator:test",
    idempotencyKey: "spent",
  });

  const overview = await getBillingOverview(deps, auth);

  expect(overview.ok && overview.value.credits).toEqual({
    availableMillicredits: 7_500_000,
    reservedMillicredits: 0,
    grantedMillicredits: 10_000_000,
    usedMillicredits: 2_500_000,
  });
  expect(overview.ok && overview.value.grants.map((grant) => grant.remainingMillicredits)).toEqual([7_500_000]);
});

// fails if: with a payment provider, the plans it sells or whether the workspace has a customer are not told
it("with a payment provider, the Owner is told the plans sold and whether the workspace has a customer", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW }, payments: new FakePaymentProvider() });
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const plans = [
    { plan: "starter", monthlyPriceUsdCents: 10_000, credits: 10_000 },
    { plan: "growth", monthlyPriceUsdCents: 35_000, credits: 40_000 },
    { plan: "scale", monthlyPriceUsdCents: 100_000, credits: 125_000 },
  ];

  const before = await getBillingOverview(deps, auth);
  await startPlanCheckout(deps, auth, {
    plan: "starter",
    successUrl: "http://web.test/s",
    cancelUrl: "http://web.test/c",
  });
  const after = await getBillingOverview(deps, auth);

  expect(before.ok && before.value.payments).toEqual({ customer: false, plans });
  expect(after.ok && after.value.payments).toEqual({ customer: true, plans });
});

// fails if: a Manager or a member reads billing, or a workspace reads another's balance
it("only the Owner reads billing, and each workspace only its own", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await setWorkspacePlan(deps, acme.auth, { plan: "starter", ...byOperator });
  const manager = await personIn(deps, acme.auth.workspaceId, bea, "manager");
  const member = await personIn(deps, acme.auth.workspaceId, cid, "member");

  expect(await getBillingOverview(deps, manager.auth)).toEqual({ ok: false, error: { code: "not_found" } });
  expect(await getBillingOverview(deps, member.auth)).toEqual({ ok: false, error: { code: "not_found" } });
  const other = await getBillingOverview(deps, globex.auth);
  expect(other.ok && [other.value.plan, other.value.credits.availableMillicredits, other.value.grants]).toEqual([
    "internal",
    0,
    [],
  ]);
});
