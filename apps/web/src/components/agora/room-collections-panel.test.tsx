import type { RoomAgentKnowledgeResponse, RoomResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #758 (ADR-0082): the Room's Knowledge, read only: the Collections each active agent brought, the suspended agents
// and what the Room requires. Nobody adds or removes a Collection in the Room, and the retirement of the admins' old
// links is not told.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bea Souza",
  email: "bea@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
const IRIS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e3";
const SALES = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const PRICING = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const ROOM: RoomResponse = {
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  lastSeq: 0,
  members: [
    { userId: ADA.id, name: ADA.name, photoVersion: null, role: "admin", status: "active" },
    { userId: BEA.id, name: BEA.name, photoVersion: null, role: "member", status: "active" },
  ],
  agents: [
    { agentId: ATLAS, name: "Atlas", archived: false },
    { agentId: SCOUT, name: "Scout", archived: false },
    { agentId: IRIS, name: "Iris", archived: false },
  ],
  canRename: true,
  canManageMembers: true,
  canManageAgents: true,
  archived: false,
  canArchive: true,
  canRestore: false,
  canMarkMemory: false,
  canStartCall: false,
  canBringAgentToMeeting: false,
  turnTaking: "natural",
  canChangeTurnTaking: false,
  welcomeNewMembers: true,
  canChangeWelcome: false,
};
/** A Collection of the Room, which `agentIds` brought: the list keeps its form, the Knowledge reading says who. */
const collection = (id: string, name: string, agentIds: string[], connectionKinds: string[] = []) => ({
  listed: { id, name, linkedBy: ADA.id, linkedAt: "2026-10-02T10:00:00.000Z", connectionKinds },
  brought: { collectionId: id, agentIds },
  required: { collectionId: id, name },
});
const KNOWLEDGE: RoomAgentKnowledgeResponse = {
  agents: [
    { agentId: ATLAS, name: "Atlas", archived: false, status: "active", missingAccess: [] },
    { agentId: SCOUT, name: "Scout", archived: false, status: "active", missingAccess: [] },
    {
      agentId: IRIS,
      name: "Iris",
      archived: false,
      status: "suspended",
      missingAccess: [
        {
          userId: BEA.id,
          name: "Bea Souza",
          collections: [{ id: PRICING, name: "Pricing" }],
          hiddenCollectionCount: 0,
        },
      ],
    },
  ],
};
// The retirement's own event, which the panel must not turn into a notice.
const RETIRED = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "collection.removed",
  author: { type: "system" },
  payload: { collectionId: PRICING, name: "Old pricing", permissionsVersion: 1, reason: "knowledge_moved_to_agents" },
  createdAt: "2026-10-02T10:00:00.000Z",
};

type Options = {
  alsoRequired?: Array<{ collectionId: string; name: string }>;
  /** The Room's agents as its basic reading has them: the active ones. */
  agents?: RoomResponse["agents"];
  agentKnowledge?: { status: number; body: unknown };
};

function renderRoom(
  user = ADA,
  collections = [collection(SALES, "Sales playbook", [ATLAS, SCOUT], ["notion"])],
  { alsoRequired = [], agentKnowledge = { status: 200, body: KNOWLEDGE }, agents = ROOM.agents }: Options = {},
) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [RETIRED], lastSeq: 1 } },
    [`/api/rooms/${ROOM_ID}/knowledge`]: {
      status: 200,
      body: {
        brought: collections.map((each) => each.brought),
        required: [...collections.map((each) => each.required), ...alsoRequired],
      },
    },
    [`/api/rooms/${ROOM_ID}/collections`]: {
      status: 200,
      body: { collections: collections.map((each) => each.listed) },
    },
    [`/api/rooms/${ROOM_ID}/agent-knowledge`]: agentKnowledge,
    [`/api/rooms/${ROOM_ID}/tools`]: { status: 200, body: { tools: [], canManageTools: false } },
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={
        user.id === ADA.id
          ? { ...ROOM, agents }
          : { ...ROOM, agents, canRename: false, canManageMembers: false, canManageAgents: false }
      }
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

async function openKnowledge() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Knowledge" }));
  return within(panel).getByRole("region", { name: "Knowledge" });
}

// fails if: an admin or a member is offered to add or remove a Collection in the Room, the Collections are not grouped
// by the active agent that brought each, or the panel tells of the retirement of an old link
it.each([
  ["an admin", ADA],
  ["a member", BEA],
])("%s reads the Knowledge by agent, with no Add, no Remove and no notice of what left", async (_, user) => {
  renderRoom(user);

  const knowledge = await openKnowledge();

  // The suspended agents come with the current knowledge, read after the panel opens.
  await within(knowledge).findByRole("region", { name: "Suspended agents" });
  const atlas = within(knowledge).getByRole("region", { name: "Atlas" });
  expect(await within(atlas).findByText("Sales playbook")).toBeTruthy();
  expect(within(atlas).getByText("Notion")).toBeTruthy();
  expect(within(within(knowledge).getByRole("region", { name: "Scout" })).getByText("Sales playbook")).toBeTruthy();
  expect(within(knowledge).queryAllByRole("button", { name: /Add|Remove/ })).toEqual([]);
  expect(within(knowledge).queryByText(/Old pricing/)).toBeNull();
  expect(within(knowledge).queryByText(/removed|moved/i)).toBeNull();
  expect(screen.queryByText(/Old pricing/)).toBeNull();
});

// fails if: a suspended agent is grouped with the active ones, or the panel does not say what keeps it out
it("a suspended agent shows apart, with who lacks what, and brings no Collection", async () => {
  renderRoom();

  const knowledge = await openKnowledge();

  const suspended = await within(knowledge).findByRole("region", { name: "Suspended agents" });
  expect(within(suspended).getByText("Iris")).toBeTruthy();
  expect(await within(suspended).findByText(/Pricing/)).toBeTruthy();
  expect(within(knowledge).queryByRole("region", { name: "Iris" })).toBeNull();
});

// fails if: the panel does not say that only people with access to every Collection can be in the Room, or an agent
// that brought nothing reads as bringing something
it("the panel says what the Room requires, and an agent that knows nothing says so", async () => {
  renderRoom(BEA, [collection(SALES, "Sales playbook", [ATLAS])]);

  const knowledge = await openKnowledge();

  expect(within(knowledge).getByText(/Only people with access to all of them can be in the Room\./)).toBeTruthy();
  const scout = await within(knowledge).findByRole("region", { name: "Scout" });
  expect(await within(scout).findByText("Knows no Collections.")).toBeTruthy();
});

// fails if: the Knowledge leaves out of what the Room requires a Collection that left after an agent answered with it
// (P9), though entering still asks for it
it("what the Room requires includes a Collection that left after an agent answered with it", async () => {
  renderRoom(BEA, undefined, { alsoRequired: [{ collectionId: PRICING, name: "Answered pricing" }] });

  const knowledge = await openKnowledge();

  const required = await within(knowledge).findByRole("region", { name: "Required to join" });
  expect(within(required).getByText("Sales playbook")).toBeTruthy();
  expect(within(required).getByText("Answered pricing")).toBeTruthy();
});

// fails if: a failed reading of the current access reads as a Room without agents, though its only agent may be
// suspended there
it("when the current access cannot be read, the Knowledge says so and does not claim the Room has no agents", async () => {
  // Iris, suspended, is the Room's only agent: its basic reading lists none.
  renderRoom(ADA, undefined, { agentKnowledge: { status: 503, body: {} }, agents: [] });

  const knowledge = await openKnowledge();

  expect(await within(knowledge).findByText("Could not reach Agora.")).toBeTruthy();
  expect(within(knowledge).queryByText(/No agents yet/)).toBeNull();
});
