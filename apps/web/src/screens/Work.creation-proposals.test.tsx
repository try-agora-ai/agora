import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp as renderAppAt, SIGNED_IN, USER } from "../testing/render-app.tsx";

const renderApp = (routes: Parameters<typeof renderAppAt>[0], path = "/") => {
  window.history.replaceState(null, "", path);
  return renderAppAt(routes, path);
};

const NEWER = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
  title: "Plan the launch",
  createdAt: "2026-10-05T10:00:00.000Z",
};
const METIS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const at = "2026-10-05T10:00:00.000Z";
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const base = {
  "/api/me": SIGNED_IN,
  "/api/rooms": NO_ROOMS,
  "/api/conversations": { status: 200, body: { conversations: [NEWER] } },
};
const opened = (conversation: typeof NEWER, events: Array<{ seq: number }>) => ({
  [`/api/conversations/${conversation.id}`]: { status: 200, body: { ...conversation, lastSeq: events.length } },
  [`/api/rooms/${conversation.id}/events`]: { status: 200, body: { events, lastSeq: events.length } },
});
const message = (seq: number, text: string) => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: { text },
  createdAt: at,
});

it.each(["creation.completed", "creation.declined"] as const)("a live %s updates the proposal card", async (type) => {
  const proposalId = "proposal_0199e5c2-7f3a-7b4c-8d5e-000000000001";
  const proposal = {
    seq: 1,
    eventId: eventId(1),
    type: "creation.proposed",
    author: { type: "agent", id: METIS },
    payload: {
      proposalId,
      proposal: {
        kind: "skill",
        name: "Refunds",
        description: "",
        whenToUse: "When asked.",
        instructions: "Check the order.",
        tools: [],
      },
    },
    createdAt: at,
  };
  const { live } = renderApp({ ...base, ...opened(NEWER, [proposal]) }, `/conversations/${NEWER.id}`);
  const card = await screen.findByRole("region", { name: "Skill proposal" });
  expect(within(card).getByText("Not created")).toBeVisible();
  await waitFor(() => expect(live.opened).toHaveLength(1));
  const payload = {
    proposalId,
    decidedBy: USER.id,
    ...(type === "creation.completed"
      ? { item: { kind: "skill", id: "skill_0199e5c2-7f3a-7b4c-8d5e-000000000009", name: "Refunds" } }
      : {}),
  };
  await act(async () =>
    live.latest().emit(
      "room.event",
      {
        roomId: NEWER.id,
        event: { seq: 2, eventId: eventId(2), type, author: { type: "system" }, payload, createdAt: at },
      },
      "2",
    ),
  );
  await waitFor(() => expect(within(card).queryByRole("button", { name: "Create" })).toBeNull());
  for (const name of ["Edit", "Decline"]) expect(within(card).queryByRole("button", { name })).toBeNull();
  if (type === "creation.completed")
    expect(within(card).getByRole("link", { name: "Open Refunds" })).toHaveAttribute(
      "href",
      "/library/skills/skill_0199e5c2-7f3a-7b4c-8d5e-000000000009",
    );
  await act(async () =>
    live.latest().emit("room.event", { roomId: NEWER.id, event: message(3, "The stream is current") }, "3"),
  );
  expect(await screen.findByText("The stream is current")).toBeVisible();
  expect(within(card).queryByRole("button", { name: "Create" })).toBeNull();
  expect(within(card).getByText(type === "creation.completed" ? "Created" : "Declined")).toBeVisible();
});

it("From conversation is offered with the released personal chat", async () => {
  renderApp(
    {
      ...base,
      "/api/library/skills": { status: 200, body: { skills: [] } },
    },
    "/library/skills",
  );
  fireEvent.keyDown(await screen.findByRole("button", { name: "Create skill" }), { key: "Enter" });
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: /From conversation/ })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /From scratch/ })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /With Metis/ })).toBeVisible();
  fireEvent.click(within(menu).getByRole("menuitem", { name: /From conversation/ }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations/new/skill"));
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue("Help me create a new skill");
});

// fails if: From conversation sends by itself, or leaves no message ready
it("From conversation opens the home with a message ready, and nothing is sent", async () => {
  const { api } = renderApp(base, "/conversations/new/skill");

  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue("Help me create a new skill");

  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
});

// fails if: a proposal does not show in its conversation, or Create does not lead to the item's page
it("a proposal of Metis shows on its card in the conversation, and Create leads to the Skill's page", async () => {
  const SKILL = "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";
  const PROPOSAL = "proposal_0199e5c2-7f3a-7b4c-8d5e-000000000002";
  const proposed = {
    seq: 2,
    eventId: eventId(2),
    type: "creation.proposed",
    author: { type: "agent", id: METIS },
    payload: {
      proposalId: PROPOSAL,
      proposal: {
        kind: "skill",
        name: "Refunds",
        description: "",
        whenToUse: "When a customer asks.",
        instructions: "Check the order.",
        tools: [],
      },
    },
    createdAt: at,
  };
  const skill = {
    id: SKILL,
    name: "Refunds",
    description: "",
    whenToUse: "When a customer asks.",
    instructions: "Check the order.",
    version: 1,
    archived: false,
    editedAt: at,
    tools: [],
    usedBy: [],
    origin: "workspace",
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Help me create a new skill"), proposed]),
      [`POST /api/conversations/${NEWER.id}/proposals/${PROPOSAL}/accept`]: {
        status: 200,
        body: { kind: "skill", skill },
      },
      [`/api/library/skills/${SKILL}`]: { status: 200, body: skill },
      "/api/library/skills": { status: 200, body: { skills: [skill] } },
    },
    `/conversations/${NEWER.id}`,
  );

  const card = await screen.findByRole("region", { name: "Skill proposal" });
  expect(within(card).getByText("Not created")).toBeVisible();

  fireEvent.click(within(card).getByRole("button", { name: "Create" }));

  await waitFor(() => expect(window.location.pathname).toBe(`/library/skills/${SKILL}`));
});

// fails if: the ordinary chat inherits a Skill draft, or changing home routes fails to start a fresh composer
it("opening a new ordinary conversation clears the Skill question without sending it", async () => {
  const { api } = renderApp(base, "/conversations/new/skill");
  const box = await screen.findByRole("textbox", { name: "Message" });
  expect(box).toHaveValue("Help me create a new skill");
  fireEvent.change(box, { target: { value: "A private draft" } });
  fireEvent.click(screen.getByRole("link", { name: "New conversation" }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations"));
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
});
