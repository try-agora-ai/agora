import type { AgentResponse } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_EVENTS, NO_ROOMS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN, USER } from "../testing/render-app.tsx";

// #647: a workspace without agents leads whoever may create one to "Create your first agent", at the home of Work and
// in an empty Room such as General.

const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: { id: USER.id, name: USER.name },
  editedBy: { id: USER.id, name: USER.name },
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};
const MODELS = { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } };
const NO_TOOLS = { status: 200, body: { tools: [] } };
const catalog = (agents: AgentResponse[], canCreate: boolean) => ({ status: 200, body: { agents, canCreate } });

// fails if: the home of a workspace without agents does not offer to create the first one, or it does not open the
// editor of a new agent
it("with no agents, the home of Work offers Create your first agent, which opens New agent", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/agents": catalog([], true),
    "/api/agents/models": MODELS,
    "/api/agents/tools": NO_TOOLS,
    "/api/agents/skills": { status: 200, body: { skills: [] } },
    "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
    "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
  });

  await screen.findByRole("heading", { level: 2, name: "No Rooms yet" });
  fireEvent.click(await within(screen.getByRole("main")).findByRole("button", { name: "Create your first agent" }));

  expect(await screen.findByRole("form", { name: "Create new agent" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/agents/new");
});

// fails if: the offer shows only on the home without Rooms, not on Choose a Room
it("on Choose a Room, a workspace without agents also offers Create your first agent", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS, "/api/agents": catalog([], true) });

  await screen.findByRole("heading", { level: 2, name: "Choose a Room" });
  expect(
    await within(screen.getByRole("main")).findByRole("button", { name: "Create your first agent" }),
  ).toBeVisible();
});

// fails if: the offer ignores the server's flag, or shows in a workspace that already has an agent
it.each([
  ["who may not create agents", catalog([], false)],
  ["a workspace that has an agent", catalog([ATLAS], true)],
])("the home of Work does not offer Create your first agent to %s", async (_, agents) => {
  const { api } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/agents": agents });

  await screen.findByRole("heading", { level: 2, name: "No Rooms yet" });
  await waitFor(() => expect(api.requests).toContain("GET /api/agents"));
  // The reading answered: what it decided is on screen.
  await waitFor(() => expect(within(screen.getByRole("main")).getByRole("button", { name: "New room" })).toBeVisible());
  expect(screen.queryByRole("button", { name: "Create your first agent" })).toBeNull();
});

// fails if: an empty Room of a workspace without agents does not offer to create the first one
it("an empty Room of a workspace without agents offers Create your first agent, which opens New agent", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      "/api/agents": catalog([], true),
      "/api/agents/models": MODELS,
      "/api/agents/tools": NO_TOOLS,
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    `/rooms/${ROOM_A.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Create your first agent" }));

  expect(await screen.findByRole("form", { name: "Create new agent" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/agents/new");
});

// fails if: an empty Room offers to create the first agent to someone the server says may not
it("an empty Room does not offer Create your first agent to who may not create agents", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      "/api/agents": catalog([], false),
    },
    `/rooms/${ROOM_A.id}`,
  );

  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(api.requests).toContain("GET /api/agents"));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible());
  expect(screen.queryByRole("button", { name: "Create your first agent" })).toBeNull();
});

// fails if: closing the editor opened by the offer leaves the address at New agent
it("closing New agent opened by the offer goes back to Library → Agents", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([], true),
      "/api/agents/models": MODELS,
      "/api/agents/tools": NO_TOOLS,
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/agents/new",
  );

  const form = await screen.findByRole("form", { name: "Create new agent" });
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(screen.getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
});
