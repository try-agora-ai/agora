import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #421: adding people, agents and Collections is a step inside Room settings, never a dialog over it
// (agora-design-system, RoomSettingsStep, #419).

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const DIEGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const noEvents = { status: 200, body: { events: [], lastSeq: 0 } };

const roomOf = (agents: { agentId: string; name: string; archived: boolean }[] = []) => ({
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
  agents,
});
const catalogAgent = (id: string, name: string) => ({
  id,
  name,
  description: `${name} helps`,
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: { id: ADA.id, name: ADA.name },
  editedBy: { id: ADA.id, name: ADA.name },
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], room = roomOf()) {
  const api = fakeApiFetch({ [EVENTS]: noEvents, ...routes });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(room, ADA.id)}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return Object.assign(api, { live });
}

async function openPanel() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  return screen.getByRole("complementary", { name: "Room details" });
}

// fails if: Add people opens a dialog, or Back forgets what was searched
it("Add people is a step in the panel, and Back returns to People keeping the search", async () => {
  renderRoom({
    [`/api/rooms/${ROOM_ID}/candidates`]: [
      {
        status: 200,
        body: { people: [{ userId: DIEGO, name: "Diego Rocha", email: "diego@acme.com", missingCollections: [] }] },
      },
      {
        status: 200,
        body: { people: [{ userId: DIEGO, name: "Diego Rocha", email: "diego@acme.com", missingCollections: [] }] },
      },
    ],
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
  });
  const panel = await openPanel();

  fireEvent.click(within(panel).getByRole("button", { name: "Add people" }));
  const step = within(panel).getByRole("region", { name: "Add people to Launch plan" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(step).getByText("People in Acme workspace")).toBeVisible();
  fireEvent.change(within(step).getByRole("searchbox", { name: "Search people" }), { target: { value: "die" } });

  fireEvent.click(within(step).getByRole("button", { name: "Back" }));
  expect(within(panel).queryByRole("region", { name: "Add people to Launch plan" })).toBeNull();
  expect(within(panel).getByRole("region", { name: "People" })).toBeVisible();
  expect(within(panel).getByRole("button", { name: "Add people" })).toHaveFocus();

  fireEvent.click(within(panel).getByRole("button", { name: "Add people" }));
  expect(within(panel).getByRole("searchbox", { name: "Search people" })).toHaveValue("die");
});

const agentChange = (seq: number, type: "agent.added" | "agent.removed", agentId = ATLAS, name = "Atlas") => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA.id },
  payload: { agentId, name },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const CATALOG = {
  status: 200,
  body: { agents: [catalogAgent(ATLAS, "Atlas"), catalogAgent(SCOUT, "Scout")], canCreate: true },
};
const offeredAgents = (step: HTMLElement) =>
  within(step)
    .queryAllByRole("checkbox")
    .map((box) => box.getAttribute("aria-label"));

async function openAgentsStep(api: ReturnType<typeof renderRoom>) {
  const panel = await openPanel();
  act(() => api.live.latest().emit("ready", { rooms: [] }));
  fireEvent.click(within(panel).getByRole("button", { name: "Agents" }));
  fireEvent.click(within(panel).getByRole("button", { name: "Add agent" }));
  const step = within(panel).getByRole("region", { name: "Add agents to Launch plan" });
  await within(step).findByRole("checkbox", { name: /Scout/ });
  return { panel, step };
}

// fails if: the Agents step reads the catalog again or empties its list when an agent leaves or joins the Room live,
// or an agent removed while it is open cannot be chosen
it("the Agents step reads its candidates once, offers an agent removed live, and leaves it out when it joins again", async () => {
  const api = renderRoom({ "/api/agents": CATALOG }, roomOf([{ agentId: ATLAS, name: "Atlas", archived: false }]));
  const { step } = await openAgentsStep(api);
  expect(within(step).getByText("An agent acts only when someone in the Room mentions it.")).toBeVisible();
  expect(offeredAgents(step)).toEqual(["Scout"]);

  act(() => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: agentChange(1, "agent.removed") }, "1"));
  expect(await within(step).findByRole("checkbox", { name: "Atlas" })).toBeInTheDocument();
  expect(offeredAgents(step)).toEqual(["Atlas", "Scout"]);

  act(() => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: agentChange(2, "agent.added") }, "2"));
  await waitFor(() => expect(offeredAgents(step)).toEqual(["Scout"]));
  expect(api.requests.filter((call) => call === "GET /api/agents")).toEqual(["GET /api/agents"]);
});

// fails if: an agent chosen here and added meanwhile by another admin stays counted and would be sent again
it("an agent chosen here that another admin adds leaves the selection and the count", async () => {
  const api = renderRoom({ "/api/agents": CATALOG });
  const { step } = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Atlas" }));
  expect(within(step).getByRole("button", { name: "Add 1 agent" })).toBeEnabled();

  act(() => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: agentChange(1, "agent.added") }, "1"));

  await waitFor(() => expect(offeredAgents(step)).toEqual(["Scout"]));
  expect(within(step).getByRole("button", { name: "Add agents" })).toBeDisabled();
});

// fails if: an add still on its way when the panel closes goes Back on the step opened afterwards
it("an add answered after the panel closed does not close the step opened again", async () => {
  const pending = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderRoom({ "/api/agents": [CATALOG, CATALOG], [`POST /api/rooms/${ROOM_ID}/agents`]: pending.promise });
  const { panel, step } = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(within(step).getByRole("button", { name: "Add 1 agent" }));
  expect(await within(step).findByRole("status")).toHaveTextContent("Adding…");

  fireEvent.click(within(panel).getByRole("button", { name: "Close Room details" }));
  const reopened = await openAgentsStep(api);
  await act(async () => pending.resolve({ status: 201, body: agentChange(1, "agent.added", SCOUT, "Scout") }));

  expect(within(reopened.panel).getByRole("region", { name: "Add agents to Launch plan" })).toBeVisible();
  await waitFor(() => expect(offeredAgents(reopened.step)).toEqual(["Atlas"]));
});

// fails if: Add people or Add agent at the start of an empty Room opens a dialog instead of the panel's step
it.each([
  ["Add people", "Add people to Launch plan"],
  ["Add agent", "Add agents to Launch plan"],
])("%s at the start of an empty Room opens its step in Room settings", async (button, step) => {
  renderRoom({
    [`/api/rooms/${ROOM_ID}/candidates`]: { status: 200, body: { people: [] } },
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
  });

  fireEvent.click(await screen.findByRole("button", { name: button }));

  const panel = screen.getByRole("complementary", { name: "Room details" });
  expect(within(panel).getByRole("region", { name: step })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

// fails if: the Room details heading steals the adding step's autofocus on a narrow screen
it.each(["Add people", "Add agent"])(
  "%s in an empty Room keeps focus in its search on a narrow screen",
  async (action) => {
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query === "(width < 80rem)",
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    }));
    try {
      renderRoom({
        [`/api/rooms/${ROOM_ID}/candidates`]: { status: 200, body: { people: [] } },
        [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
        [COLLECTIONS]: { status: 200, body: { collections: [] } },
        "/api/agents": CATALOG,
      });
      fireEvent.click(await screen.findByRole("button", { name: action }));
      expect(
        screen.getByRole("searchbox", { name: action === "Add people" ? "Search people" : "Search agents" }),
      ).toHaveFocus();
    } finally {
      media.mockRestore();
    }
  },
);
