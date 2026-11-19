import { AddRoomAgentBody, RemoveRoomAgentBody, type RoomAgentKnowledgeResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { writes } from "@/testing/requests.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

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
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const NOVA = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";

type RoomAgent = { agentId: string; name: string; archived: boolean };
const roomWith = (agents: RoomAgent[]) => ({
  id: ROOM_ID,
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
  agents,
});

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const KNOWLEDGE = `/api/rooms/${ROOM_ID}/agent-knowledge`;
const knowledge = (agents: RoomAgent[]) => ({
  status: 200,
  body: {
    agents: agents.map((agent): RoomAgentKnowledgeResponse["agents"][number] => ({
      ...agent,
      status: "active",
      missingAccess: [],
    })),
  },
});
const at = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  author: { type: "user", id: ADA.id },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const agentChange = (seq: number, type: "agent.added" | "agent.removed", agentId: string, name: string) => ({
  ...at(seq),
  type,
  payload: { agentId, name },
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });
const catalogAgent = (id: string, name: string, archived = false) => ({
  id,
  name,
  description: `${name} helps`,
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived,
  createdBy: { id: ADA.id, name: ADA.name },
  editedBy: { id: ADA.id, name: ADA.name },
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user = ADA, agents: RoomAgent[] = []) {
  const api = fakeApiFetch({ [KNOWLEDGE]: knowledge(agents), ...routes });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={roomAs(roomWith(agents), user.id)}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

async function openMembers() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Agents" }));
  await waitFor(() =>
    expect(within(panel).getByRole("button", { name: "Refresh access" })).not.toHaveAttribute("aria-busy"),
  );
  return panel;
}
const agentsSection = (panel: HTMLElement) => within(panel).getByRole("region", { name: "Agents" });
const chooseRemove = (section: HTMLElement) => {
  fireEvent.keyDown(within(section).getByRole("button", { name: "Actions for Atlas" }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove from Room" }));
};
// What each row says, without its button (#887: About and Remove from Room sit in the row's menu).
const agentRows = (section: HTMLElement) =>
  within(section)
    .queryAllByRole("listitem")
    .map((row) =>
      [...row.childNodes]
        .filter((node) => node.nodeName !== "BUTTON")
        .map((node) => node.textContent)
        .join(""),
    );

// fails if: the panel leaves agents out, hides an archived one, or misses the Agent badge or the Archived mark (#419:
// an archived agent shows Archived in place of Agent)
it("the panel lists the Room's agents with the Agent badge, an archived one marked Archived", async () => {
  renderRoom({ [EVENTS]: page([], 0) }, ADA, [
    { agentId: ATLAS, name: "Atlas", archived: false },
    { agentId: NOVA, name: "Nova", archived: true },
  ]);

  const section = agentsSection(await openMembers());

  expect(agentRows(section)).toEqual(["ATAtlasAgent", "NONovaArchived"]);
  expect(within(section).getByRole("button", { name: "Add agent" })).toBeEnabled();
});

// fails if: an ordinary member sees Add agent or Remove, or the empty Room does not say how to add one
it("an ordinary member sees the agents without Add agent or actions", async () => {
  renderRoom({ [EVENTS]: page([], 0) }, BEA, [{ agentId: ATLAS, name: "Atlas", archived: false }]);

  const section = agentsSection(await openMembers());

  expect(within(section).queryByRole("button", { name: "Add agent" })).toBeNull();
  expect(within(section).queryByRole("button", { name: /^Remove .* from Room$/ })).toBeNull();
});

// fails if: a Room with no agents shows an empty section without the hint
it("with no agents, the section says how to add one", async () => {
  renderRoom({ [EVENTS]: page([], 0) });

  const section = agentsSection(await openMembers());

  expect(within(section).getByText("No agents yet. Add one to make it available to mention.")).toBeVisible();
});

// fails if: Add agent offers an archived agent or one already in the Room, or the chosen one is not added
it("Add agent offers the catalog's active agents not in the Room, and adds the chosen one with a line for everyone", async () => {
  const api = renderRoom(
    {
      [EVENTS]: page([], 0),
      [KNOWLEDGE]: [
        knowledge([{ agentId: ATLAS, name: "Atlas", archived: false }]),
        knowledge([
          { agentId: ATLAS, name: "Atlas", archived: false },
          { agentId: SCOUT, name: "Scout", archived: false },
        ]),
      ],
      "/api/agents": {
        status: 200,
        body: {
          agents: [catalogAgent(ATLAS, "Atlas"), catalogAgent(NOVA, "Nova", true), catalogAgent(SCOUT, "Scout")],
          canCreate: true,
        },
      },
      [`POST /api/rooms/${ROOM_ID}/agents`]: { status: 201, body: agentChange(1, "agent.added", SCOUT, "Scout") },
    },
    ADA,
    [{ agentId: ATLAS, name: "Atlas", archived: false }],
  );
  const panel = await openMembers();

  fireEvent.click(within(agentsSection(panel)).getByRole("button", { name: "Add agent" }));
  const step = within(panel).getByRole("region", { name: /^Add agents to / });
  expect(await within(step).findByRole("checkbox", { name: /Scout/ })).toBeInTheDocument();
  expect(within(step).queryByRole("checkbox", { name: /Atlas|Nova/ })).toBeNull();
  fireEvent.click(within(step).getByRole("checkbox", { name: /Scout/ }));
  fireEvent.click(within(step).getByRole("button", { name: "Add 1 agent" }));

  await waitFor(() => expect(within(panel).queryByRole("region", { name: /^Add agents to / })).toBeNull());
  expect(AddRoomAgentBody.parse(api.bodies.at(-1))).toMatchObject({ agentId: SCOUT });
  await waitFor(() => expect(agentRows(agentsSection(panel))).toEqual(["ATAtlasAgent", "SCScoutAgent"]));
  expect(within(screen.getByRole("log", { name: "Conversation" })).getByRole("note")).toHaveTextContent(
    "Ada Lovelace added Scout",
  );
});

// fails if: removing an agent does not ask first, does not ask the API, or leaves it in the panel
it("Remove from Room asks first, then takes the agent out, with a line for everyone", async () => {
  const api = renderRoom(
    {
      [EVENTS]: page([], 0),
      [KNOWLEDGE]: [knowledge([{ agentId: ATLAS, name: "Atlas", archived: false }]), knowledge([])],
      [`DELETE /api/rooms/${ROOM_ID}/agents/${ATLAS}`]: {
        status: 201,
        body: agentChange(1, "agent.removed", ATLAS, "Atlas"),
      },
    },
    ADA,
    [{ agentId: ATLAS, name: "Atlas", archived: false }],
  );
  const section = agentsSection(await openMembers());

  chooseRemove(section);
  // pen.dev: Room / Members / Remove an agent.
  const alert = await screen.findByRole("alertdialog", { name: "Remove Atlas from Product launch?" });
  expect(alert).toHaveTextContent(
    "Atlas stops being available to mention in Product launch. An admin can add it again later.",
  );
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(alert).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(agentRows(agentsSection(screen.getByRole("complementary")))).toEqual([]));
  await waitFor(() =>
    expect(within(section).getByRole("button", { name: "Refresh access" })).not.toHaveAttribute("aria-busy"),
  );
  expect(agentRows(agentsSection(screen.getByRole("complementary")))).toEqual([]);
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(RemoveRoomAgentBody.parse(api.bodies.at(-1))).toBeTruthy();
  expect(within(screen.getByRole("log", { name: "Conversation" })).getByRole("note")).toHaveTextContent(
    "Ada Lovelace removed Atlas",
  );
});

// fails if: a removal that failed closes the confirmation, or does not say why
it("a removal that failed keeps the confirmation open with the reason", async () => {
  renderRoom(
    { [EVENTS]: page([], 0), [`DELETE /api/rooms/${ROOM_ID}/agents/${ATLAS}`]: new TypeError("Failed to fetch") },
    ADA,
    [{ agentId: ATLAS, name: "Atlas", archived: false }],
  );
  const section = agentsSection(await openMembers());
  chooseRemove(section);

  const alert = await screen.findByRole("alertdialog", { name: "Remove Atlas from Product launch?" });
  fireEvent.click(within(alert).getByRole("button", { name: "Remove" }));

  // pen.dev: Room / Members / Removing an agent failed.
  expect(await within(alert).findByText("Could not reach Agora.")).toBeVisible();
  fireEvent.click(within(alert).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  expect(agentRows(agentsSection(screen.getByRole("complementary")))).toEqual(["ATAtlasAgent"]);
  // Closing the confirmation gives the focus back to the menu that opened it.
  await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Atlas" })).toHaveFocus());
});

// fails if: a mention shows as plain text, an agent mention misses its badge, or an old message keeps an old name
it("a mention shows highlighted with the current name, and the person mentioned sees the message highlighted", async () => {
  renderRoom(
    {
      [EVENTS]: page(
        [
          {
            ...at(1),
            author: { type: "user", id: BEA.id },
            type: "message.posted",
            payload: {
              text: "@Atlas ask @Ada Lovelace",
              mentions: [
                { type: "agent", id: ATLAS },
                { type: "user", id: ADA.id },
              ],
              mentionSpans: [
                { start: 0, end: 6, type: "agent", id: ATLAS },
                { start: 11, end: 24, type: "user", id: ADA.id },
              ],
            },
          },
        ],
        1,
      ),
    },
    ADA,
    // Renamed in the catalog since the message was written.
    [{ agentId: ATLAS, name: "Atlas Prime", archived: false }],
  );

  const message = await screen.findByRole("article");
  expect(within(message).getByText("@Atlas Prime")).toHaveAttribute("data-mention", "agent");
  // #482: the mention is told apart by its tint, without a badge in the sentence.
  expect(within(message).queryByText("Agent")).toBeNull();
  expect(within(message).getByText("@Ada Lovelace")).toHaveAttribute("data-mention", "user");
  expect(message).toHaveAttribute("data-mentions-you", "true");
  expect(within(message).getByText("Mentions you")).toBeInTheDocument();
});
