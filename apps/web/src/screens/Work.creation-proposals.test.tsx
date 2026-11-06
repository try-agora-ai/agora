import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER } from "../testing/render-app.tsx";

beforeEach(() => vi.stubEnv("VITE_PERSONAL_CHAT", "true"));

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

it("From conversation waits for the personal chat release gate", async () => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "false");
  renderApp(
    {
      ...base,
      "/api/library/skills": { status: 200, body: { skills: [] } },
    },
    "/library/skills",
  );
  fireEvent.keyDown(await screen.findByRole("button", { name: "Create skill" }), { key: "Enter" });
  const menu = await screen.findByRole("menu");
  expect(within(menu).queryByRole("menuitem", { name: /From conversation/ })).toBeNull();
  expect(within(menu).getByRole("menuitem", { name: /From scratch/ })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /With Metis/ })).toBeVisible();
});
