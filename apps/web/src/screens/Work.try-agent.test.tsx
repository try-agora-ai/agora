import type { AgentResponse } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_EVENTS, NO_ROOMS, renderApp, roomDetail, SIGNED_IN, USER } from "../testing/render-app.tsx";

// #649: once the agent is saved, "Try it in a Room" opens a Room "Test <agent>" with only the person and the agent, and
// the composer starting with the mention.

const ADA = { id: USER.id, name: USER.name };
const SCOUT: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
  name: "Scout",
  description: "Finds sources",
  instructions: "Cite them.",
  model: { id: "gpt-5", name: "GPT-5" },
  reasoningLevel: "low",
  version: 1,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
  editReason: null,
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};
const TEST_ROOM = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c7",
  name: "Test Scout",
  createdAt: "2026-10-31T10:00:00.000Z",
};
const MODELS = { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } };
const catalog = (agents: AgentResponse[]) => ({ status: 200, body: { agents, canCreate: true } });
const EDIT_PATH = `/library/agents/${SCOUT.id}/edit`;
const ADDED = {
  status: 201,
  body: {
    seq: 1,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    author: { type: "user", id: ADA.id },
    createdAt: "2026-10-31T10:00:00.000Z",
    type: "agent.added",
    payload: { agentId: SCOUT.id, name: "Scout" },
  },
};
const FAILED = { status: 503, body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" } };

function renderEditor(path: string, routes: Parameters<typeof renderApp>[0]) {
  window.history.replaceState(null, "", path);
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      [`/api/rooms/${TEST_ROOM.id}`]: roomDetail(TEST_ROOM),
      [`/api/rooms/${TEST_ROOM.id}/events`]: NO_EVENTS,
      [`/api/rooms/${TEST_ROOM.id}/runs/attention`]: { status: 200, body: { runs: [] } },
      [`/api/rooms/${TEST_ROOM.id}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
      [`/api/rooms/${TEST_ROOM.id}/collections`]: { status: 200, body: { collections: [] } },
      ...routes,
    },
    path,
  );
}

const panel = () => screen.getByRole("complementary", { name: "Agent summary" });

// fails if: creating an agent does not lead to trying it, or Try it in a Room does not open the Room with the agent
// and the composer starting with its mention
it("creating an agent offers Try it in a Room, which opens Test <agent> with the composer mentioning it", async () => {
  const { api } = renderEditor("/library/agents/new", {
    // #741: the catalog under the editor and the editor of the new agent; once created, the catalog read again and the
    // editor of the agent.
    "/api/agents": [catalog([]), catalog([]), catalog([SCOUT]), catalog([SCOUT])],
    "POST /api/agents": { status: 201, body: SCOUT },
    "POST /api/rooms": { status: 201, body: TEST_ROOM },
    [`POST /api/rooms/${TEST_ROOM.id}/agents`]: ADDED,
  });
  await screen.findByRole("form", { name: "Create new agent" });
  // #762: a new agent opens on Metis; its Summary is beside it.
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Summary" }));
  expect(within(panel()).queryByRole("button", { name: "Try it in a Room" })).toBeNull();

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Scout" } });
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Cite them." } });
  await screen.findByRole("option", { name: "GPT-5" });
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  expect(api.bodies).toEqual([]);
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );

  await waitFor(() => expect(window.location.pathname).toBe(EDIT_PATH));
  const summary = await screen.findByRole("complementary", { name: "Agent summary" });
  expect(await within(summary).findByText("Scout is ready. Try it with you alone in a Room.")).toBeVisible();
  fireEvent.click(within(panel()).getByRole("button", { name: "Try it in a Room" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Test Scout" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${TEST_ROOM.id}`);
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@Scout ");
  expect(api.bodies.slice(1)).toEqual([{ name: "Test Scout" }, { eventId: expect.any(String), agentId: SCOUT.id }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a failed add leaves the person outside the Room created, hides the error, or trying again creates another
// Room
it("when adding the agent fails, the person is in the Room created with the error, and trying again reuses it", async () => {
  const { api } = renderEditor(EDIT_PATH, {
    "/api/agents": catalog([SCOUT]),
    "POST /api/rooms": { status: 201, body: TEST_ROOM },
    [`POST /api/rooms/${TEST_ROOM.id}/agents`]: [FAILED, ADDED],
  });
  fireEvent.click(
    await within(await screen.findByRole("complementary", { name: "Agent summary" })).findByRole("button", {
      name: "Try it in a Room",
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Test Scout" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${TEST_ROOM.id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't add Scout to this Room. Go back to Scout and choose Try it in a Room again.",
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");

  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe(EDIT_PATH));
  fireEvent.click(
    await within(await screen.findByRole("complementary", { name: "Agent summary" })).findByRole("button", {
      name: "Try it in a Room",
    }),
  );

  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("@Scout "));
  expect(api.requests.filter((request) => request === "POST /api/rooms")).toHaveLength(1);
  expect(api.requests.filter((request) => request === `POST /api/rooms/${TEST_ROOM.id}/agents`)).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a Room that could not be created moves the person, or the editor does not say so
it("when the Room cannot be created, the person stays in the editor and reads why", async () => {
  renderEditor(EDIT_PATH, { "/api/agents": catalog([SCOUT]), "POST /api/rooms": FAILED });

  fireEvent.click(
    await within(await screen.findByRole("complementary", { name: "Agent summary" })).findByRole("button", {
      name: "Try it in a Room",
    }),
  );

  expect(await within(panel()).findByRole("alert")).toHaveTextContent("Couldn't create the Room. Try again.");
  expect(window.location.pathname).toBe(EDIT_PATH);
});
