import type {
  BillingOverviewResponse,
  ChecklistItemId,
  CollectionListResponse,
  LibraryFileResponse,
  OnboardingResponse,
  TeamTemplateListResponse,
} from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { FirstAccess } from "./first-access.tsx";

// #1412 (ADR-0172): the first run of a new workspace in a page of its own, five steps read from the server, ending
// with the plan: the Trial by default, or the provider's checkout, which comes back here.

const NOTHING_DONE = (["team", "tool", "knowledge", "invite", "ask"] as const).map((id: ChecklistItemId) => ({
  id,
  done: false,
}));
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const state = (step: OnboardingResponse["step"], extra: Partial<OnboardingResponse> = {}): OnboardingResponse => ({
  step,
  companyDescription: null,
  companyArea: null,
  teamTemplate: null,
  landingRoomId: null,
  checklist: { dismissed: false, items: NOTHING_DONE },
  ...extra,
});
const ok = (body: unknown, status = 200) => ({ status, body });

const template = (id: string, name: string, tools: string[]) => ({
  id,
  name,
  description: `${name} agents.`,
  icon: "target",
  agents: [{ name: `${name} lead`, description: "Leads", icon: "target" }],
  roomName: name,
  suggestedTools: tools,
  firstTasks: [],
});
const TEMPLATES: TeamTemplateListResponse = {
  canCreate: true,
  templates: [
    template("support", "Support", ["Zendesk"]),
    template("sales", "Sales", ["HubSpot"]),
    { ...template("scratch", "Start from scratch", []), agents: [], roomName: null },
  ],
};
const CREATED = {
  agents: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Lead", inRoom: true }],
  roomId: ROOM_ID,
  firstTasks: [],
};

const PLANS = [
  { plan: "starter", monthlyPriceUsdCents: 10_000, credits: 10_000 },
  { plan: "growth", monthlyPriceUsdCents: 35_000, credits: 40_000 },
] as const;
const TRIAL: BillingOverviewResponse = {
  plan: "trial",
  status: "trial",
  cycle: { startedAt: "2026-11-30T09:00:00.000Z", endsAt: "2026-12-30T09:00:00.000Z" },
  pastDueSince: null,
  credits: {
    availableMillicredits: 2_000_000,
    reservedMillicredits: 0,
    cycleGrantedMillicredits: 2_000_000,
    cycleUsedMillicredits: 0,
    coversNewRun: true,
  },
  grants: [],
  storage: { storedFileBytes: 0, storedFileBytesLimit: null, indexedChunks: 0, indexedChunksLimit: null },
  canManagePayments: true,
  payments: { customer: false, subscribedPlan: null, autoTopUpHeld: false, plans: [...PLANS] },
};

function renderFirstAccess(
  onboarding: OnboardingResponse,
  routes: Parameters<typeof fakeApiFetch>[0],
  checkoutOutcome: string | null = null,
) {
  const api = fakeApiFetch(routes);
  const visited: string[] = [];
  const answered: OnboardingResponse[] = [];
  const went: string[] = [];
  render(
    <FirstAccess
      client={createApiClient({ fetch: api.fetch })}
      onboarding={onboarding}
      workspaceName="Acme"
      onAnswered={(next) => answered.push(next)}
      onSignedOut={vi.fn()}
      go={(path) => went.push(path)}
      goTo={(url) => visited.push(url)}
      checkoutOutcome={checkoutOutcome}
    />,
  );
  return { api, visited, answered, went };
}

// fails if: the workspace step does not send the name, the area and the sentence, or keeps Work around it
it("the workspace step sends the new name, the area and what the company does", async () => {
  const { api, answered } = renderFirstAccess(state("company"), {
    "PUT /api/onboarding/company": ok(state("team", { companyArea: "sales" })),
  });

  const step = screen.getByRole("form", { name: "Your workspace" });
  expect(screen.getByText("Step 1 of 5")).toBeVisible();
  fireEvent.change(within(step).getByLabelText("Workspace name"), { target: { value: "Acme Solar" } });
  fireEvent.click(within(step).getByRole("radio", { name: "Sales" }));
  fireEvent.change(within(step).getByLabelText("What does your company do?"), {
    target: { value: "We sell solar panels to farms." },
  });
  fireEvent.click(within(step).getByRole("button", { name: "Continue" }));

  await waitFor(() => expect(answered.map((next) => next.step)).toEqual(["team"]));
  expect(api.bodies).toEqual([{ description: "We sell solar panels to farms.", area: "sales", name: "Acme Solar" }]);
});

// fails if: Skip sends anything but an empty answer, or renames the workspace
it("Skip on the workspace step sends no description and keeps the name", async () => {
  const { api } = renderFirstAccess(state("company"), { "PUT /api/onboarding/company": ok(state("team")) });

  fireEvent.click(within(screen.getByRole("form", { name: "Your workspace" })).getByRole("button", { name: "Skip" }));

  await waitFor(() => expect(api.bodies).toEqual([{ description: null }]));
});

// fails if: the area's team is not chosen first, several teams cannot be created at once, or the step is not read again
it("the team step starts with the area's team and creates each team chosen", async () => {
  const { api, answered } = renderFirstAccess(state("team", { companyArea: "sales" }), {
    "/api/team-templates": ok(TEMPLATES),
    "POST /api/team-templates/support/team": ok(CREATED, 201),
    "POST /api/team-templates/sales/team": ok(CREATED, 201),
    "/api/onboarding": ok(state("knowledge", { teamTemplate: "sales" })),
  });

  const step = screen.getByRole("form", { name: "Your team" });
  const support = await within(step).findByRole("button", { name: /^Support/ });
  expect(support).toHaveAttribute("aria-pressed", "false");
  expect(within(step).getByRole("button", { name: /^Sales/ })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(support);
  fireEvent.click(within(step).getByRole("button", { name: "Create 2 teams" }));

  await waitFor(() => expect(answered.map((next) => next.step)).toEqual(["knowledge"]));
  expect(api.requests.filter((call) => call.startsWith("POST"))).toEqual([
    "POST /api/team-templates/sales/team",
    "POST /api/team-templates/support/team",
  ]);
});

// fails if: "Start from scratch" is not the team step skipped
it("Start from scratch skips the team step with no agents", async () => {
  const { api } = renderFirstAccess(state("team"), {
    "/api/team-templates": ok(TEMPLATES),
    "POST /api/team-templates/scratch/team": ok({ agents: [], roomId: null, firstTasks: [] }, 201),
    "/api/onboarding": ok(state("knowledge", { teamTemplate: "scratch" })),
  });

  const step = screen.getByRole("form", { name: "Your team" });
  await within(step).findByRole("button", { name: /^Support/ });
  fireEvent.click(within(step).getByRole("button", { name: "Start from scratch" }));

  await waitFor(() => expect(api.requests).toContain("POST /api/team-templates/scratch/team"));
});

const COMPANY_ID = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const COLLECTIONS: CollectionListResponse = {
  canCreate: true,
  collections: [
    {
      id: COMPANY_ID,
      name: "Company",
      items: [],
      createdAt: "2026-11-30T09:00:00.000Z",
      canManage: true,
      canManageContent: true,
      isCompany: true,
      peopleWithAccess: null,
      roomCount: null,
    },
  ],
};
const UPLOADED: LibraryFileResponse = {
  id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
  name: "handbook.md",
  kind: "md",
  sizeBytes: 12,
  status: "queued",
  textBytes: null,
  failureCode: null,
  createdAt: "2026-11-30T09:00:00.000Z",
  uploadedBy: null,
};

// fails if: a file is not sent to the Company, the team's Tools are not offered, or Continue does not leave the step
it("the knowledge step sends a file to the Company and offers the team's Tools", async () => {
  const { api, answered, went } = renderFirstAccess(state("knowledge", { teamTemplate: "support" }), {
    "/api/team-templates": ok(TEMPLATES),
    "/api/collections": ok(COLLECTIONS),
    [`POST /api/collections/${COMPANY_ID}/files`]: ok(UPLOADED, 202),
    "POST /api/onboarding/knowledge/done": ok(state("invite")),
  });

  const step = screen.getByRole("form", { name: "What your agents know" });
  fireEvent.click(await within(step).findByRole("button", { name: "Connect Zendesk" }));
  expect(went).toEqual(["/library/tools"]);
  const file = new File(["# Handbook"], "handbook.md", { type: "text/markdown" });
  fireEvent.change(await within(step).findByLabelText("Upload a file to Company"), { target: { files: [file] } });
  expect(await within(step).findByText("handbook.md is in Company.")).toBeVisible();
  fireEvent.click(within(step).getByRole("button", { name: "Continue" }));

  await waitFor(() => expect(answered.map((next) => next.step)).toEqual(["invite"]));
  expect(api.requests).toContain(`POST /api/collections/${COMPANY_ID}/files`);
});

// fails if: the plan step does not default to the Trial, or ends the first run without the server
it("Continue on Trial ends the first run on the Trial", async () => {
  const { api, answered } = renderFirstAccess(state("plan"), {
    "/api/billing": ok(TRIAL),
    "POST /api/onboarding/plan/done": ok(state("done", { landingRoomId: ROOM_ID })),
  });

  const step = screen.getByRole("form", { name: "Choose how to continue" });
  expect(await within(step).findByText(/Trial ends on/)).toBeVisible();
  fireEvent.click(within(step).getByRole("button", { name: "Continue on Trial" }));

  await waitFor(() => expect(answered.map((next) => next.step)).toEqual(["done"]));
  expect(api.bodies).toEqual([{ choice: "trial" }]);
});

// fails if: choosing a plan does not open the checkout that comes back to the first run
it("Choose a plan opens the provider's checkout, coming back to the first run", async () => {
  const { api, visited } = renderFirstAccess(state("plan"), {
    "/api/billing": ok(TRIAL),
    "POST /api/billing/checkout": ok({ url: "https://checkout.fake/c/1" }),
  });

  fireEvent.click(await screen.findByRole("button", { name: "Choose Growth" }));

  await waitFor(() => expect(visited).toEqual(["https://checkout.fake/c/1"]));
  expect(api.bodies).toEqual([{ plan: "growth", returnTo: "onboarding" }]);
});

// fails if: coming back from the checkout is shown as paid before the webhook, or a cancel is not told
it("back from the checkout: waiting for the confirmation, confirmed, or canceled", async () => {
  const waiting = renderFirstAccess(
    state("plan"),
    {
      "/api/billing": ok(TRIAL),
      "POST /api/onboarding/plan/done": ok(state("done")),
    },
    "success",
  );
  expect(await screen.findByText(/Waiting for the payment provider to confirm the payment/)).toBeVisible();
  // Coming back proves no payment: nothing says it was received until the webhook confirms it.
  expect(screen.queryByText(/Payment received|Payment confirmed/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(waiting.api.bodies).toEqual([{ choice: "checkout" }]));
});

it("back from a paid checkout, the plan step says the plan is confirmed", async () => {
  renderFirstAccess(
    state("plan"),
    {
      "/api/billing": ok({
        ...TRIAL,
        plan: "growth",
        status: "active",
        payments: { ...TRIAL.payments, subscribedPlan: "growth" },
      }),
    },
    "success",
  );

  expect(await screen.findByText("Payment confirmed. You're on Growth.")).toBeVisible();
});

it("back from a canceled checkout, the plan step says the Trial goes on", async () => {
  renderFirstAccess(state("plan"), { "/api/billing": ok(TRIAL) }, "canceled");

  expect(await screen.findByText("Checkout canceled. You're still on the Trial.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue on Trial" })).toBeVisible();
});

// fails if: a server without a payment provider offers a checkout that cannot open
it("without payments in the app, the plan step offers only the Trial", async () => {
  renderFirstAccess(state("plan"), { "/api/billing": ok({ ...TRIAL, payments: null }) });

  expect(await screen.findByText(/Plans aren't sold in the app here yet/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Choose / })).toBeNull();
});
