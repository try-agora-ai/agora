import type {
  AgentListResponse,
  ChecklistItemId,
  InviteSentResponse,
  OnboardingResponse,
  TeamTemplateListResponse,
} from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "../testing/render-app.tsx";

// Launch pack (ADR-0121): the Owner of a new workspace walks three short steps, read from the server, and keeps a
// "Get started" checklist on Work's home whose rows come from the workspace's data.

const NOTHING_DONE = (["team", "tool", "knowledge", "invite", "ask"] as const).map((id: ChecklistItemId) => ({
  id,
  done: false,
}));
const onboarding = (step: OnboardingResponse["step"], extra: Partial<OnboardingResponse> = {}) => ({
  status: 200,
  body: {
    step,
    companyDescription: null,
    teamTemplate: null,
    checklist: { dismissed: false, items: NOTHING_DONE },
    ...extra,
  } satisfies OnboardingResponse,
});
const TEMPLATES = {
  status: 200,
  body: {
    canCreate: true,
    templates: [
      {
        id: "product",
        name: "Product team",
        description: "Plan, research and write about what you build.",
        icon: "lightbulb",
        agents: [
          { name: "PM", description: "Priorities", icon: "target" },
          { name: "Researcher", description: "Research", icon: "search" },
        ],
        roomName: "Product",
        suggestedTools: ["Linear", "Notion"],
        firstTasks: [{ agent: "PM", text: "what should we build next?" }],
      },
      {
        id: "scratch",
        name: "Start from scratch",
        description: "No agents yet.",
        icon: "plus",
        agents: [],
        roomName: null,
        suggestedTools: [],
        firstTasks: [],
      },
    ],
  } satisfies TeamTemplateListResponse,
};
const AGENTS = { status: 200, body: { agents: [], canCreate: true } };
const BASE = { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/agents": AGENTS };

// fails if: the steps do not open at the server's step, an answer is not sent, or the next step is not the server's
it("the Owner answers what the company does, then picks a team that is created in one click", async () => {
  const { api } = renderApp({
    ...BASE,
    "/api/onboarding": [onboarding("company"), onboarding("team"), onboarding("invite")],
    "PUT /api/onboarding/company": onboarding("team"),
    "/api/team-templates": TEMPLATES,
    "POST /api/team-templates/product/team": {
      status: 201,
      body: {
        agents: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "PM", inRoom: true }],
        roomId: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
        firstTasks: [
          {
            agent: { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "PM" },
            text: "what should we build next?",
          },
        ],
      },
    },
  });

  const company = await screen.findByRole("form", { name: "Welcome to Agora" });
  fireEvent.change(within(company).getByLabelText("What does your company do?"), {
    target: { value: "We sell solar panels to farms." },
  });
  fireEvent.click(within(company).getByRole("button", { name: "Continue" }));

  const team = await screen.findByRole("form", { name: "Start with a ready team" });
  expect(within(team).getByText("Step 2 of 3")).toBeVisible();
  const product = await within(team).findByRole("button", { name: /Product team/ });
  expect(product).toHaveAttribute("aria-pressed", "true");
  expect(product).toHaveTextContent("Works well with Linear, Notion");
  fireEvent.click(within(team).getByRole("button", { name: "Create team" }));

  expect(await screen.findByRole("form", { name: "Invite your teammates" })).toBeVisible();
  expect(api.bodies).toContainEqual({ description: "We sell solar panels to farms." });
  expect(api.requests).toContain("POST /api/team-templates/product/team");
});

// fails if: Skip does not answer the step with nothing
it("Skip on the company step sends no description", async () => {
  const { api } = renderApp({
    ...BASE,
    "/api/onboarding": [onboarding("company"), onboarding("team")],
    "PUT /api/onboarding/company": onboarding("team"),
    "/api/team-templates": TEMPLATES,
  });

  fireEvent.click(
    within(await screen.findByRole("form", { name: "Welcome to Agora" })).getByRole("button", { name: "Skip" }),
  );

  await screen.findByRole("form", { name: "Start with a ready team" });
  expect(api.bodies).toContainEqual({ description: null });
});

const INVITE_LINK = "http://localhost:5173/invite#token=tok_fabio";
const invited = (link: string | null) => ({
  status: 201,
  body: {
    invite: {
      id: "invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1",
      email: "fabio@acme.com",
      status: "pending",
      expiresAt: "2026-11-25T12:00:00.000Z",
      inviterName: "Ada Lovelace",
    },
    resent: false,
    emailSent: link === null,
    link,
  } satisfies InviteSentResponse,
});

async function inviteFabio() {
  const step = await screen.findByRole("form", { name: "Invite your teammates" });
  fireEvent.change(within(step).getByLabelText("Email"), { target: { value: "fabio@acme.com" } });
  fireEvent.click(within(step).getByRole("button", { name: "Send invite" }));
  return step;
}

// fails if: the invite step says "Invite sent" for an email that did not go out, or hides the link to share instead
it("when the invite email did not go out, the step says so and offers the link to copy", async () => {
  renderApp({ ...BASE, "/api/onboarding": onboarding("invite"), "POST /api/invites": invited(INVITE_LINK) });

  const step = await inviteFabio();

  expect(
    await within(step).findByText("The email to fabio@acme.com wasn't sent. Send this link another way."),
  ).toBeVisible();
  expect(within(step).getByRole("textbox", { name: "Invite link for fabio@acme.com" })).toHaveValue(INVITE_LINK);
  expect(within(step).getByRole("button", { name: "Copy" })).toBeVisible();
  expect(within(step).queryByText(/Invite sent to/)).toBeNull();
});

// fails if: sending the invite again keeps the copy state of the old link, whose token the new invite replaced
it("after Copy, sending the invite again shows the new link with a fresh Copy", async () => {
  const newLink = "http://localhost:5173/invite#token=tok_fabio_again";
  renderApp({
    ...BASE,
    "/api/onboarding": onboarding("invite"),
    "POST /api/invites": [invited(INVITE_LINK), invited(newLink)],
  });

  const step = await inviteFabio();
  // jsdom has no clipboard: Copy reports the failure, a state that belongs to this link only.
  fireEvent.click(await within(step).findByRole("button", { name: "Copy" }));
  expect(await within(step).findByRole("alert")).toHaveTextContent("Couldn't copy. The link is selected");
  await inviteFabio();

  await waitFor(() =>
    expect(within(step).getByRole("textbox", { name: "Invite link for fabio@acme.com" })).toHaveValue(newLink),
  );
  expect(within(step).queryByText(/Couldn't copy/)).toBeNull();
  expect(within(step).getAllByRole("textbox", { name: /Invite link/ })).toHaveLength(1);
});

// fails if: an invite whose email went out is no longer listed as sent, or offers a link nobody needs
it("when the invite email went out, the step lists it as sent", async () => {
  renderApp({ ...BASE, "/api/onboarding": onboarding("invite"), "POST /api/invites": invited(null) });

  const step = await inviteFabio();

  expect(await within(step).findByText("Invite sent to fabio@acme.com")).toBeVisible();
  expect(within(step).queryByRole("textbox", { name: /Invite link/ })).toBeNull();
});

// fails if: the checklist does not show the server's rows, a row does not lead where it is done, or Dismiss is local
it("the checklist shows what is done and leads to each place; Dismiss closes it on the server", async () => {
  const items = NOTHING_DONE.map((item) => (item.id === "team" ? { ...item, done: true } : item));
  const { api } = renderApp({
    ...BASE,
    "/api/onboarding": onboarding("done", { checklist: { dismissed: false, items } }),
    "POST /api/onboarding/checklist/dismiss": onboarding("done", { checklist: { dismissed: true, items } }),
  });

  const checklist = await screen.findByRole("region", { name: "Get started" });
  expect(within(checklist).getByText("1 of 5 done")).toBeVisible();
  expect(within(checklist).getByText("(done)")).toBeInTheDocument();
  expect(within(checklist).queryByRole("button", { name: "Create your team" })).toBeNull();
  fireEvent.click(within(checklist).getByRole("button", { name: "Dismiss Get started" }));

  await waitFor(() => expect(screen.queryByRole("region", { name: "Get started" })).toBeNull());
  expect(api.requests).toContain("POST /api/onboarding/checklist/dismiss");
  expect(screen.queryByRole("form", { name: "Welcome to Agora" })).toBeNull();
});

// fails if: a checklist row does not open its page
it("Connect a tool opens Library → Tools", async () => {
  renderApp({
    ...BASE,
    "/api/onboarding": onboarding("done"),
    "/api/library/tools": { status: 200, body: { tools: [], canCreate: true } },
  });

  fireEvent.click(
    within(await screen.findByRole("region", { name: "Get started" })).getByRole("button", { name: "Connect a tool" }),
  );

  await waitFor(() => expect(window.location.pathname).toBe("/library/tools"));
});

// fails if: a member, or an Owner of a workspace from before the first run, sees the steps or the checklist
it("a member sees neither the steps nor the checklist, and does not ask for them", async () => {
  const { api } = renderApp({
    ...BASE,
    "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } },
  });

  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  expect(api.requests).not.toContain("GET /api/onboarding");
  expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
});

// fails if: the home keeps offering "Create your first agent" after the team created the workspace's agents
it("after the team is created, the home no longer offers Create your first agent", async () => {
  const { api } = renderApp({
    ...BASE,
    "/api/agents": [
      AGENTS,
      {
        status: 200,
        body: {
          agents: [
            {
              id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
              name: "PM",
              description: "Priorities",
              instructions: "Keep the roadmap.",
              model: { id: "gpt-6-luna", name: "GPT-6 Luna" },
              reasoningLevel: "low",
              version: 1,
              archived: false,
              createdBy: { id: USER.id, name: USER.name },
              editedBy: { id: USER.id, name: USER.name },
              editReason: null,
              canManage: true,
              tools: [],
              skills: [],
              collections: [],
              hiddenCollectionCount: 0,
            },
          ],
          canCreate: true,
        } satisfies AgentListResponse,
      },
    ],
    "/api/onboarding": [onboarding("team"), onboarding("done")],
    "/api/team-templates": TEMPLATES,
    "POST /api/team-templates/product/team": {
      status: 201,
      body: {
        agents: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "PM", inRoom: true }],
        roomId: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
        firstTasks: [
          {
            agent: { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "PM" },
            text: "what should we build next?",
          },
        ],
      },
    },
  });

  const team = await screen.findByRole("form", { name: "Start with a ready team" });
  expect(await screen.findByRole("button", { name: "Create your first agent", hidden: true })).toBeInTheDocument();
  await within(team).findByRole("button", { name: /Product team/ });
  fireEvent.click(within(team).getByRole("button", { name: "Create team" }));

  await waitFor(() => expect(screen.queryByRole("form", { name: "Start with a ready team" })).toBeNull());
  await waitFor(() => expect(api.requests.filter((call) => call === "GET /api/agents")).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Create your first agent" })).toBeNull());
});
