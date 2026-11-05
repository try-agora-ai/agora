import type { RoomEvent, SkillResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import type { ProposalEvent } from "@/lib/creation-proposals.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { CreationProposalCard } from "./creation-proposal-card.tsx";

// #848: the card of what Metis proposes: Create, Edit and Decline; nothing is created before a click, and once decided
// it only says what became of it.

const CONVERSATION = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a001";
const PROPOSAL = "proposal_0199e5c2-7f3a-7b4c-8d5e-6f708192a002";
const SKILL = "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a003";
const USER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a004";
const TOOL = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a005";
const ACCEPT = `POST /api/conversations/${CONVERSATION}/proposals/${PROPOSAL}/accept`;
const DECLINE = `POST /api/conversations/${CONVERSATION}/proposals/${PROPOSAL}/decline`;

const PROPOSED: ProposalEvent = {
  seq: 2,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a002",
  type: "creation.proposed",
  author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a006" },
  payload: {
    proposalId: PROPOSAL,
    proposal: {
      kind: "skill",
      name: "Refunds",
      description: "Handles refunds.",
      whenToUse: "When a customer asks for a refund.",
      instructions: "Check the order first.",
      tools: [{ id: TOOL, name: "Linear" }],
    },
  },
  createdAt: "2026-11-05T09:41:00.000Z",
};

const decision = (type: "creation.completed" | "creation.declined"): RoomEvent =>
  type === "creation.completed"
    ? {
        seq: 3,
        eventId: "0199e5c2-7f3a-8b4c-8d5e-6f708192a007",
        type,
        author: { type: "system" },
        payload: {
          proposalId: PROPOSAL,
          decidedBy: USER,
          item: { kind: "skill", id: SKILL, name: "Refunds, edited" },
        },
        createdAt: "2026-11-05T09:42:00.000Z",
      }
    : {
        seq: 3,
        eventId: "0199e5c2-7f3a-8b4c-8d5e-6f708192a007",
        type,
        author: { type: "system" },
        payload: { proposalId: PROPOSAL, decidedBy: USER },
        createdAt: "2026-11-05T09:42:00.000Z",
      };

const CREATED: SkillResponse = {
  id: SKILL,
  name: "Refunds",
  description: "Handles refunds.",
  whenToUse: "When a customer asks for a refund.",
  instructions: "Check the order first.",
  version: 1,
  archived: false,
  editedAt: "2026-11-05T09:42:00.000Z",
  tools: [{ id: TOOL, name: "Linear" }],
  usedBy: [],
  origin: "workspace",
};
const LINEAR = {
  id: TOOL,
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  authMethod: "api_key",
  accountMode: "shared",
  connectedAccounts: 0,
  audience: null,
  account: { name: "agora-bot@acme.com" },
  connectedBy: { id: USER, name: "Ana Lima" },
  connectedAt: "2026-10-25T13:14:00.000Z",
  needsReconnecting: false,
  needsReconnectingSince: null,
  operations: [],
};

function renderCard(routes: Parameters<typeof fakeApiFetch>[0], events: RoomEvent[] = [PROPOSED]) {
  const api = fakeApiFetch(routes);
  const opened: string[] = [];
  let refreshes = 0;
  render(
    <CreationProposalCard
      proposal={PROPOSED}
      events={events}
      conversationId={CONVERSATION}
      client={createApiClient({ fetch: api.fetch })}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onOpenItem={(item) => opened.push(item.id)}
      refresh={async () => {
        refreshes += 1;
        return true;
      }}
    />,
  );
  return { api, opened, refreshes: () => refreshes };
}

const card = () => screen.getByRole("region", { name: "Skill proposal" });
const button = (name: string) => within(card()).getByRole("button", { name });

// fails if: the card leaves out what would be created, or shows it as created
it("shows the whole configuration, not created, and calls nothing until a click", () => {
  const { api } = renderCard({});

  for (const text of [
    "Refunds",
    "Handles refunds.",
    "When a customer asks for a refund.",
    "Check the order first.",
    "Linear",
  ]) {
    expect(within(card()).getByText(text)).toBeVisible();
  }
  expect(within(card()).getByText("Not created")).toBeVisible();
  expect(button("Create")).toBeEnabled();
  expect(button("Edit")).toBeEnabled();
  expect(button("Decline")).toBeEnabled();
  expect(api.bodies).toEqual([]);
});

// fails if: Create sends a configuration of the client's, or does not lead to the item
it("Create asks the server to create what was proposed, and opens the item", async () => {
  const { api, opened, refreshes } = renderCard({ [ACCEPT]: { status: 200, body: { kind: "skill", skill: CREATED } } });

  fireEvent.click(button("Create"));

  await waitFor(() => expect(opened).toEqual([SKILL]));
  expect(api.bodies).toEqual([{}]);
  expect(refreshes()).toBe(1);
  expect(within(card()).getByText("Created")).toBeVisible();
  expect(within(card()).queryByRole("button", { name: "Create" })).toBeNull();
});

// fails if: a refusal spends the proposal or hides why
it("a refusal says why and keeps the proposal open", async () => {
  renderCard({
    [ACCEPT]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "The name is taken",
        status: 409,
        code: "skill_name_taken",
        detail: "name: Another skill in this workspace has this name.",
      },
    },
  });

  fireEvent.click(button("Create"));

  expect(await within(card()).findByRole("alert")).toHaveTextContent("Another skill in this workspace has this name.");
  expect(button("Create")).toBeEnabled();
  expect(button("Edit")).toBeEnabled();
  expect(within(card()).getByText("Not created")).toBeVisible();
});

// fails if: Decline creates, or the card goes on offering actions
it("Decline tells the server, and the card follows the log", async () => {
  const { api, refreshes } = renderCard({ [DECLINE]: { status: 204, body: null } });

  fireEvent.click(button("Decline"));

  await waitFor(() => expect(refreshes()).toBe(1));
  expect(api.requests).toEqual([DECLINE]);
});

// fails if: a created proposal still offers actions, or has no way to the item
it("from the log, a created proposal shows Created with a link and no actions", () => {
  const { opened } = renderCard({}, [PROPOSED, decision("creation.completed")]);

  expect(within(card()).getByText("Created")).toBeVisible();
  for (const name of ["Create", "Edit", "Decline"]) {
    expect(within(card()).queryByRole("button", { name })).toBeNull();
  }
  fireEvent.click(within(card()).getByRole("link", { name: "Open Refunds, edited" }));
  expect(opened).toEqual([SKILL]);
});

// fails if: a declined proposal still offers actions
it("from the log, a declined proposal shows Declined and no actions", () => {
  renderCard({}, [PROPOSED, decision("creation.declined")]);

  expect(within(card()).getByText("Declined")).toBeVisible();
  for (const name of ["Create", "Edit", "Decline"]) {
    expect(within(card()).queryByRole("button", { name })).toBeNull();
  }
});

// fails if: Edit saves on opening, or opens another form than the editor filled with the proposal
it("Edit opens the editor filled in, and saving there creates through the proposal", async () => {
  const { api, opened } = renderCard({
    "/api/library/tools": { status: 200, body: { tools: [LINEAR] } },
    [ACCEPT]: { status: 200, body: { kind: "skill", skill: { ...CREATED, name: "Refunds, edited" } } },
  });

  fireEvent.click(button("Edit"));

  const name = await screen.findByLabelText("Name");
  expect(name).toHaveValue("Refunds");
  expect(screen.getByLabelText("Instructions")).toHaveValue("Check the order first.");
  expect(api.requests).toEqual(["GET /api/library/tools"]);

  fireEvent.change(name, { target: { value: "Refunds, edited" } });
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  fireEvent.click(await screen.findByRole("button", { name: "Create skill" }));

  await waitFor(() => expect(opened).toEqual([SKILL]));
  expect(api.bodies).toEqual([
    {
      skill: {
        name: "Refunds, edited",
        description: "Handles refunds.",
        whenToUse: "When a customer asks for a refund.",
        instructions: "Check the order first.",
        toolIds: [TOOL],
      },
    },
  ]);
});

// fails if: Cancel loses the proposal, asks with nothing changed, or does not warn of what was typed
it("cancelling the editor returns to the open proposal, warning only when something changed", async () => {
  const { api } = renderCard({ "/api/library/tools": { status: 200, body: { tools: [LINEAR] } } });

  fireEvent.click(button("Edit"));
  await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByLabelText("Name")).toBeNull();
  expect(button("Create")).toBeEnabled();

  fireEvent.click(button("Edit"));
  await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Changed" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));

  await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  expect(within(card()).getByText("Refunds")).toBeVisible();
  expect(api.bodies).toEqual([]);
});

// fails if: a Tool retired since the proposal blocks the save in the editor with no way out
it("in the editor, a Tool retired since the proposal is left out, and said so", async () => {
  renderCard({ "/api/library/tools": { status: 200, body: { tools: [] } } });

  fireEvent.click(button("Edit"));

  expect(await screen.findByText("A Tool Metis proposed is no longer available, so it was left out.")).toBeVisible();
  expect(screen.getByText("0 selected")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByLabelText("Name")).toBeNull();
});
