import type { BillingOverviewResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { WorkspaceBilling } from "./workspace-billing.tsx";

// #1340: Manage → Billing, the Owner's plan, credits and storage, in each state of the plan.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-20T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const PLANS = [
  { plan: "starter", monthlyPriceUsdCents: 10_000, credits: 10_000 },
  { plan: "growth", monthlyPriceUsdCents: 35_000, credits: 40_000 },
  { plan: "scale", monthlyPriceUsdCents: 100_000, credits: 125_000 },
] as const;

const ACTIVE: BillingOverviewResponse = {
  plan: "starter",
  status: "active",
  cycle: { startedAt: "2027-01-10T09:00:00.000Z", endsAt: "2027-02-10T09:00:00.000Z" },
  pastDueSince: null,
  credits: {
    availableMillicredits: 7_500_000,
    reservedMillicredits: 5_000,
    cycleGrantedMillicredits: 10_000_000,
    cycleUsedMillicredits: 2_500_000,
    coversNewRun: true,
  },
  grants: [
    {
      kind: "plan_monthly",
      amountMillicredits: 10_000_000,
      remainingMillicredits: 7_500_000,
      expiresAt: "2027-02-10T09:00:00.000Z",
    },
  ],
  storage: {
    storedFileBytes: 1_200_000_000,
    storedFileBytesLimit: 10_000_000_000,
    indexedChunks: 4_210,
    indexedChunksLimit: 100_000,
  },
  canManagePayments: true,
  payments: { customer: true, subscribedPlan: "starter", autoTopUpHeld: false, plans: [...PLANS] },
};

const INTERNAL: BillingOverviewResponse = {
  plan: "internal",
  status: "active",
  cycle: null,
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
};

const ok = (body: unknown) => ({ status: 200, body });

function renderBilling(routes: Parameters<typeof fakeApiFetch>[0], checkoutOutcome: string | null = null) {
  // #1369: a plan of its own also reads the agents' caps, and (#1370) whether its Routines are paused; a test about
  // them scripts its own.
  const api = fakeApiFetch({
    "/api/billing/agent-caps": ok({ agents: [] }),
    "/api/billing/spend-pause": ok({ pause: null }),
    ...routes,
  });
  const visited: string[] = [];
  render(
    <WorkspaceBilling
      client={createApiClient({ fetch: api.fetch })}
      workspaceName="Acme"
      onSignedOut={vi.fn()}
      goTo={(url) => visited.push(url)}
      checkoutOutcome={checkoutOutcome}
    />,
  );
  return { api, visited };
}

const region = (name: string) => screen.getByRole("region", { name });

// fails if: an Owner on a paid plan does not see the plan, its status and cycle, the credits left and used, each grant
// with its expiry, the storage against the limits, or the way to the portal
it("an active plan shows the cycle, the credits, the grants, the storage and the portal", async () => {
  const { visited } = renderBilling({
    "/api/billing": ok(ACTIVE),
    "POST /api/billing/portal": ok({ url: "https://portal.fake/p/1" }),
  });

  const plan = await screen.findByRole("region", { name: "Plan" });

  expect(plan).toHaveTextContent("PlanActiveStarterCurrent cycle: Jan 10 to Feb 10");
  expect(region("Credits available")).toHaveTextContent(
    "Credits available7,5005 credits held by agents at workUsed of this cycle's credits2,500 of 10,000 credits",
  );
  expect(
    within(screen.getByRole("list", { name: "Credit grants" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Plan credits7,500 of 10,000 credits left, until Feb 10"]);
  expect(region("Storage")).toHaveTextContent(
    "StorageFiles1.2 GB of 10 GBIndexed knowledge4,210 chunks of 100,000 chunksMeasured once a day.",
  );
  expect(screen.getByRole("button", { name: "Switch to Starter" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Manage payment and invoices" }));

  await vi.waitFor(() => expect(visited).toEqual(["https://portal.fake/p/1"]));
});

// fails if: a larger plan is not asked for as a change of the subscription, or the Owner is not told when it applies
it("switching to a larger plan asks the API for the change and says when it applies", async () => {
  const { api } = renderBilling({
    "/api/billing": ok(ACTIVE),
    "POST /api/billing/plan": ok({ when: "now" }),
  });

  fireEvent.click(await screen.findByRole("button", { name: "Switch to Growth" }));

  expect(await screen.findByRole("status")).toHaveTextContent(
    "The plan changes as soon as the payment for the rest of this cycle goes through.",
  );
  expect(api.bodies).toEqual([{ plan: "growth" }]);
});

// fails if: a workspace without a subscription is not offered the checkout of each paid plan, or is offered a portal
it("a workspace on Trial subscribes to a plan through the checkout", async () => {
  const trial: BillingOverviewResponse = {
    ...ACTIVE,
    plan: "trial",
    status: "trial",
    payments: { customer: false, subscribedPlan: null, autoTopUpHeld: false, plans: [...PLANS] },
  };
  const { visited } = renderBilling({
    "/api/billing": ok(trial),
    "POST /api/billing/checkout": ok({ url: "https://checkout.fake/c/1" }),
  });

  expect(await screen.findByRole("heading", { name: "Subscribe to a plan" })).toBeVisible();
  expect(region("Plan")).toHaveTextContent("PlanTrialTrial");
  expect(screen.queryByRole("button", { name: "Manage payment and invoices" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Subscribe to Scale" }));

  await vi.waitFor(() => expect(visited).toEqual(["https://checkout.fake/c/1"]));
});

// fails if: a customer kept from a checkout left halfway reads as a subscription, so the Owner, on a paid plan the
// operator set, is offered only a plan change the API refuses instead of the checkout
it("a paid plan without a live subscription offers the checkout, and the portal for the customer", async () => {
  renderBilling({
    "/api/billing": ok({
      ...ACTIVE,
      payments: { customer: true, subscribedPlan: null, autoTopUpHeld: false, plans: [...PLANS] },
    }),
  });

  expect(await screen.findByRole("heading", { name: "Subscribe to a plan" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Subscribe to Starter" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Manage payment and invoices" })).toBeVisible();
});

// fails if: a past-due plan does not warn since when, or a held one does not say agents stopped (ADR-0152)
it.each([
  ["past_due", "A payment failed on Jan 12. Update the card in the billing portal before the grace period ends."],
  ["held", "Payment is overdue, so agents can't start new runs. Update the card in the billing portal to resume."],
] as const)("a plan %s warns the Owner", async (status, warning) => {
  renderBilling({ "/api/billing": ok({ ...ACTIVE, status, pastDueSince: "2027-01-12T09:00:00.000Z" }) });

  expect(await screen.findByRole("alert")).toHaveTextContent(warning);
  expect(region("Plan")).toHaveTextContent(status === "held" ? "On hold" : "Past due");
});

// fails if: a canceled plan is offered its own plan as current, or does not say until when the credits last
it("a canceled plan says until when the credits last, and offers to subscribe again", async () => {
  renderBilling({
    "/api/billing": ok({ ...ACTIVE, status: "canceled", payments: { ...ACTIVE.payments, subscribedPlan: null } }),
  });

  expect(
    await screen.findByText("The subscription was canceled. The credits already paid for last until Feb 10."),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Subscribe to Starter" })).toBeEnabled();
});

// fails if: a workspace on the internal plan, without a payment provider, is not told it has no plan and whom to ask
it("a workspace without a plan nor a payment provider says so, and how to change it", async () => {
  renderBilling({ "/api/billing": ok(INTERNAL) });

  expect(
    await screen.findByText("This workspace has no plan yet, so its agents work without a credit limit."),
  ).toBeVisible();
  expect(region("Plan")).toHaveTextContent(/^PlanNo plan$/);
  expect(region("Storage")).toHaveTextContent("Files0 KB, no limitIndexed knowledge0 chunks, no limit");
  expect(screen.getByText(/contact the Agora team/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

// fails if: the way back from a paid checkout does not say the plan follows the provider's confirmation
it("back from a paid checkout, the page says the plan follows the payment provider", async () => {
  renderBilling({ "/api/billing": ok(ACTIVE) }, "success");

  expect(await screen.findByText(/^Payment received\./)).toBeVisible();
});

// fails if: Billing that fails to load does not say so, with Try again, or a reading in progress shows no state
it("Billing says it loads, then that it failed, and Try again reads it again", async () => {
  const again = Promise.withResolvers<{ status: number; body: unknown }>();
  renderBilling({ "/api/billing": [{ status: 500, body: {} }, again.promise] });

  expect(screen.getByRole("status", { name: "Loading billing" })).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Couldn’t load billing" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  again.resolve(ok(ACTIVE));

  expect(await screen.findByRole("region", { name: "Plan" })).toBeVisible();
});

const TRIAL: BillingOverviewResponse = {
  ...ACTIVE,
  plan: "trial",
  status: "trial",
  cycle: { startedAt: "2027-01-10T09:00:00.000Z", endsAt: "2027-02-09T09:00:00.000Z" },
  credits: { ...ACTIVE.credits, availableMillicredits: 1_500_000, cycleGrantedMillicredits: 2_000_000 },
  payments: { customer: false, subscribedPlan: null, autoTopUpHeld: false, plans: [...PLANS] },
};

// fails if: an Owner on a running Trial is not told when it ends and that subscribing keeps the agents working (#1352)
it("a running Trial says when it ends and that a plan keeps the agents working", async () => {
  renderBilling({ "/api/billing": ok(TRIAL) });

  expect(
    await screen.findByText("The trial ends on Feb 9. Subscribe to a plan to keep agents working after it."),
  ).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Subscribe to Starter" })).toBeEnabled();
});

// fails if: a Trial whose credits no longer cover a new Run, by what is left or by its 30 days, does not warn that new
// runs stopped and point to the plans, even with credits left below a Run's reservation (#1352, ADR-0157)
it.each<[string, BillingOverviewResponse]>([
  [
    "its credits no longer cover a Run",
    { ...TRIAL, credits: { ...TRIAL.credits, availableMillicredits: 1_000, coversNewRun: false } },
  ],
  [
    "its days are over",
    {
      ...TRIAL,
      cycle: { startedAt: "2026-12-10T09:00:00.000Z", endsAt: "2027-01-09T09:00:00.000Z" },
      credits: { ...TRIAL.credits, coversNewRun: false },
    },
  ],
])("a Trial over because %s warns that agents stopped and offers the plans", async (_, overview) => {
  renderBilling({ "/api/billing": ok(overview) });

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The trial is over, so agents can't start new runs. Subscribe to a plan to continue.",
  );
  expect(screen.getByRole("button", { name: "Subscribe to Starter" })).toBeEnabled();
});

// fails if: a Trial past its days, while billing is not enforced (new Runs still start), says agents stopped (#1352)
it("a Trial past its days whose credits still cover a Run, in shadow, warns of nothing", async () => {
  renderBilling({
    "/api/billing": ok({
      ...TRIAL,
      cycle: { startedAt: "2026-12-10T09:00:00.000Z", endsAt: "2027-01-09T09:00:00.000Z" },
      credits: { ...TRIAL.credits, availableMillicredits: 0 },
    }),
  });

  expect(await screen.findByRole("heading", { name: "Subscribe to a plan" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/^The trial/)).toBeNull();
});

// fails if: an Owner does not see each agent's caps and spend, or a saved cap does not reach the API as typed; or a
// workspace without a plan of its own shows caps that hold nothing (#1369, ADR-0164)
it("an Owner sees each agent's caps and spend, and saves a cap", async () => {
  const { api } = renderBilling({
    "/api/billing": ok(ACTIVE),
    "/api/billing/agent-caps": ok({
      agents: [
        {
          agentId: "agent_0198c0de-0000-7000-8000-00000000000a",
          name: "Atlas",
          cap: { mode: "warn", dailyCredits: 50, cycleCredits: null },
          spentTodayCredits: 12,
          spentInCycleCredits: 340,
        },
      ],
    }),
    "PUT /api/billing/agent-caps/agent_0198c0de-0000-7000-8000-00000000000a": { status: 204, body: null },
  });

  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  expect(atlas).toHaveTextContent("Spent 12 credits today, 340 credits this cycle");
  expect(within(atlas).getByLabelText("Daily usage limit")).toHaveValue("50");
  expect(within(atlas).getByLabelText("When reached")).toHaveValue("warn");
  fireEvent.change(within(atlas).getByLabelText("Cycle usage limit"), { target: { value: "1000" } });
  fireEvent.change(within(atlas).getByLabelText("When reached"), { target: { value: "hard" } });
  fireEvent.click(within(atlas).getByRole("button", { name: "Save" }));

  expect(await within(atlas).findByRole("status")).toHaveTextContent("Saved.");
  expect(api.bodies).toEqual([{ mode: "hard", dailyCredits: 50, cycleCredits: 1000 }]);
});

// fails if: a cap that is not a whole number of credits above zero is sent
it("a cap of zero is not sent, and says why", async () => {
  const { api } = renderBilling({
    "/api/billing": ok(ACTIVE),
    "/api/billing/agent-caps": ok({
      agents: [
        {
          agentId: "agent_0198c0de-0000-7000-8000-00000000000a",
          name: "Atlas",
          cap: null,
          spentTodayCredits: 0,
          spentInCycleCredits: 0,
        },
      ],
    }),
  });

  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  fireEvent.change(within(atlas).getByLabelText("Daily usage limit"), { target: { value: "0" } });
  fireEvent.click(within(atlas).getByRole("button", { name: "Save" }));

  expect(within(atlas).getByRole("alert")).toHaveTextContent("A usage limit is a whole number of credits above zero.");
  expect(api.bodies).toEqual([]);
});

// fails if: the Owner is not told that a charge whose fate the provider never told holds the automatic top-up, or is
// told so while nothing holds it (ADR-0161)
it.each([
  [
    true,
    "Automatic top-up is on hold while a charge is checked with the payment provider. No new charge is made until it's settled.",
  ],
  [false, null],
] as const)("an automatic top-up held by an unsettled charge is shown: %s", async (held, line) => {
  renderBilling({
    "/api/billing": ok({ ...ACTIVE, payments: { ...ACTIVE.payments, autoTopUpHeld: held } }),
  });

  const credits = await screen.findByRole("region", { name: "Credits available" });
  if (line === null) {
    expect(within(credits).queryByRole("status")).toBeNull();
  } else {
    expect(within(credits).getByRole("status")).toHaveTextContent(line);
  }
});

// fails if: an Owner is not told that the Routines are paused for spending fast, or the one click does not resume them
// and take the band away (#1370, ADR-0165)
it("Routines paused for spending fast show a band, and Resume Routines releases them", async () => {
  const { api } = renderBilling({
    "/api/billing": ok(ACTIVE),
    "/api/billing/spend-pause": ok({
      pause: { pausedAt: "2027-01-20T11:30:00.000Z", spentCredits: 2_500, poolCredits: 10_000 },
    }),
    "POST /api/billing/spend-pause/release": { status: 204, body: null },
  });

  const band = await screen.findByRole("region", { name: "Routines paused" });
  expect(band).toHaveTextContent(
    "Routines are paused: this workspace spent 2,500 of its 10,000 credits in an hour. Routines don't fire on their own until you resume them; messages, calls and Run now still work.",
  );
  fireEvent.click(within(band).getByRole("button", { name: "Resume Routines" }));

  await vi.waitFor(() => expect(screen.queryByRole("region", { name: "Routines paused" })).toBeNull());
  expect(api.requests.filter((call) => call.startsWith("POST"))).toEqual(["POST /api/billing/spend-pause/release"]);
});

/** #1378: what a Manager reads, the same Billing without the payment data. */
const AS_MANAGER: BillingOverviewResponse = { ...ACTIVE, canManagePayments: false, payments: null };

// fails if: a Manager is offered a payment action (subscribe, switch, the portal) or told to contact the Agora team as
// if the server sold no plan, or misses the plan, the credits, the storage or the agents' caps they set (#1378)
it("a Manager sees the plan, the credits, the storage and the caps, without payment actions", async () => {
  renderBilling({
    "/api/billing": ok(AS_MANAGER),
    "/api/billing/agent-caps": ok({
      agents: [
        {
          agentId: "agent_0198c0de-0000-7000-8000-00000000000a",
          name: "Atlas",
          cap: null,
          spentTodayCredits: 0,
          spentInCycleCredits: 0,
        },
      ],
    }),
  });

  expect(await screen.findByRole("region", { name: "Plan" })).toHaveTextContent(
    "PlanActiveStarterCurrent cycle: Jan 10 to Feb 10",
  );
  expect(region("Credits available")).toHaveTextContent("Used of this cycle's credits2,500 of 10,000 credits");
  expect(region("Storage")).toBeVisible();
  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  expect(within(atlas).getByRole("button", { name: "Save" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Manage payment and invoices" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Plans" })).toBeNull();
  expect(screen.queryByText(/contact the Agora team/)).toBeNull();
});

// fails if: a Manager is told to do what only an Owner does, the card or the subscription, instead of asking one (#1378)
it.each([
  [
    { status: "past_due", pastDueSince: "2027-01-15T09:00:00.000Z" },
    "A payment failed on Jan 15. Ask an Owner to update the card before the grace period ends.",
  ],
  [
    { status: "held" },
    "Payment is overdue, so agents can't start new runs. Ask an Owner to update the card to resume.",
  ],
  [
    { plan: "trial", status: "trial", credits: { ...ACTIVE.credits, coversNewRun: false } },
    "The trial is over, so agents can't start new runs. Ask an Owner to subscribe to a plan.",
  ],
] as const)("a Manager on a plan that needs payment is told to ask an Owner: %o", async (state, notice) => {
  renderBilling({ "/api/billing": ok({ ...AS_MANAGER, ...state }) });

  expect(await screen.findByRole("alert")).toHaveTextContent(notice);
});

// fails if: a Manager is not told the Routines are paused, or is offered to resume them, which only an Owner does (#1378)
it("a Manager sees Routines paused for spending fast, without Resume Routines", async () => {
  renderBilling({
    "/api/billing": ok(AS_MANAGER),
    "/api/billing/spend-pause": ok({
      pause: { pausedAt: "2027-01-20T11:30:00.000Z", spentCredits: 2_500, poolCredits: 10_000 },
    }),
  });

  const band = await screen.findByRole("region", { name: "Routines paused" });
  expect(band).toHaveTextContent(
    "Routines are paused: this workspace spent 2,500 of its 10,000 credits in an hour. Routines don't fire on their own until an Owner resumes them; messages, calls and Run now still work.",
  );
  expect(within(band).queryByRole("button")).toBeNull();
});
