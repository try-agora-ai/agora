import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #421: adding people, agents and Collections is a step inside Room settings, never a dialog over it
// (agora-design-system, RoomSettingsStep, #419).

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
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
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], room = roomOf()) {
  const api = fakeApiFetch({ [EVENTS]: noEvents, ...routes });
  const live = fakeRealtime();
  render(
    <RoomView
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
  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));
  return screen.getByRole("complementary", { name: "Room settings" });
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

// fails if: the Agents step reads the catalog again, or empties its list, when an agent joins or leaves the Room live
it("the Agents step reads its candidates once and keeps them while agents are added and removed live", async () => {
  const api = renderRoom(
    {
      "/api/agents": {
        status: 200,
        body: { agents: [catalogAgent(ATLAS, "Atlas"), catalogAgent(SCOUT, "Scout")], canCreate: true },
      },
    },
    roomOf([{ agentId: ATLAS, name: "Atlas", archived: false }]),
  );
  const panel = await openPanel();
  act(() => api.live.latest().emit("ready", { rooms: [] }));

  fireEvent.click(within(panel).getByRole("button", { name: "Add agent" }));
  const step = within(panel).getByRole("region", { name: "Add agents to Launch plan" });
  expect(within(step).getByText("An agent acts only when someone in the Room mentions it.")).toBeVisible();
  expect(await within(step).findByRole("checkbox", { name: /Scout/ })).toBeInTheDocument();

  const change = (seq: number, type: "agent.added" | "agent.removed") => ({
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
    type,
    author: { type: "user", id: ADA.id },
    payload: { agentId: ATLAS, name: "Atlas" },
    createdAt: "2026-10-02T10:00:00.000Z",
  });
  act(() => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: change(1, "agent.removed") }, "1"));
  act(() => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: change(2, "agent.added") }, "2"));

  // Both changes reached the Room: the conversation shows their lines.
  expect(
    await within(screen.getByRole("log", { name: "Conversation" }))
      .findAllByRole("note")
      .then((notes) => notes.map((note) => note.textContent)),
  ).toEqual(["Ada Lovelace removed Atlas", "Ada Lovelace added Atlas"]);
  await act(async () => undefined);
  expect(within(step).getByRole("checkbox", { name: /Scout/ })).toBeInTheDocument();
  expect(api.requests.filter((call) => call === "GET /api/agents")).toEqual(["GET /api/agents"]);
});

// fails if: Add people or Add agent at the start of an empty Room opens a dialog instead of the panel's step
it.each([
  ["Add people", "Add people to Launch plan"],
  ["Add agent", "Add agents to Launch plan"],
])("%s at the start of an empty Room opens its step in Room settings", async (button, step) => {
  renderRoom({
    [`/api/rooms/${ROOM_ID}/candidates`]: { status: 200, body: { people: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
  });

  fireEvent.click(await screen.findByRole("button", { name: button }));

  const panel = screen.getByRole("complementary", { name: "Room settings" });
  expect(within(panel).getByRole("region", { name: step })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});
