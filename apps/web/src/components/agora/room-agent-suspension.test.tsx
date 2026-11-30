import type { AgentResponse, RoomAgentKnowledgeResponse, RoomEvent, RoomResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada",
  email: "ada@acme.test",
  photoVersion: null,
};
const BRUNO = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bruno",
  email: "bruno@acme.test",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const AGENT_ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const SALES = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a1";
const PRICING = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a2";
const KNOWLEDGE = `/api/rooms/${ROOM_ID}/agent-knowledge`;
const ROOM: RoomResponse = {
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-11-05T10:00:00.000Z",
  lastSeq: 3,
  members: [
    { userId: ADA.id, name: ADA.name, photoVersion: null, role: "admin", status: "active" },
    { userId: BRUNO.id, name: BRUNO.name, photoVersion: null, role: "member", status: "active" },
  ],
  agents: [],
  canRename: true,
  canManageMembers: true,
  canManageAgents: true,
  canManageCollections: true,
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
const OLD_EVENT: RoomEvent = {
  seq: 3,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a9a1",
  type: "agent.suspended",
  author: { type: "user", id: ADA.id },
  createdAt: "2026-11-05T10:00:00.000Z",
  payload: {
    agentId: AGENT_ID,
    name: "Atlas",
    collections: [
      { collectionId: SALES, name: "Sales playbook" },
      { collectionId: PRICING, name: "Pricing" },
    ],
    userIds: [BRUNO.id],
    hiddenCollectionCount: 0,
  },
};
const CURRENT_AGENT: RoomAgentKnowledgeResponse["agents"][number] = {
  agentId: AGENT_ID,
  name: "Atlas",
  archived: false,
  status: "suspended",
  missingAccess: [
    { userId: BRUNO.id, name: "Bruno", collections: [{ id: PRICING, name: "Pricing" }], hiddenCollectionCount: 0 },
  ],
};
const CURRENT: RoomAgentKnowledgeResponse = { agents: [CURRENT_AGENT] };

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0] = {}, user = ADA, agents: RoomResponse["agents"] = []) {
  let signedOut = 0;
  let about = 0;
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [OLD_EVENT], lastSeq: 3 } },
    [`/api/rooms/${ROOM_ID}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_ID}/collections`]: { status: 200, body: { collections: [] } },
    [`/api/rooms/${ROOM_ID}/tools`]: { status: 200, body: { tools: [], canManageTools: true } },
    [KNOWLEDGE]: { status: 200, body: CURRENT },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={
        user.id === ADA.id
          ? { ...ROOM, agents }
          : {
              ...ROOM,
              agents,
              canRename: false,
              canManageMembers: false,
              canManageAgents: false,
              canManageCollections: false,
              canArchive: false,
            }
      }
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => {
        signedOut += 1;
      }}
      onRemoved={() => undefined}
      onOpenAgents={() => {
        about += 1;
      }}
    />,
  );
  return { api, live, signedOut: () => signedOut, about: () => about };
}

async function agentsPanel() {
  fireEvent.click(await screen.findByRole("button", { name: "Launch plan" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Agents" }));
  return panel;
}

// fails if: Room details omit suspended agents or explain them with an old event instead of current access
it("shows the current suspension reason after access changed without another suspension event", async () => {
  renderRoom();
  const panel = await agentsPanel();
  expect(await within(panel).findByText("Bruno can't read Pricing.")).toBeVisible();
  expect(within(panel).getByText("Unavailable in this Room")).toBeVisible();
  expect(within(panel).queryByText(/Sales playbook/)).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Request access" })).toBeNull();
});

// fails if: the self-service request is missing for hidden knowledge or retries send a second email identity
it("requests the viewer's missing access for an archived agent and reuses an uncertain request", async () => {
  let release!: (reply: { status: number; body: { hiddenCollectionCount: number } }) => void;
  const waiting = new Promise<{ status: number; body: { hiddenCollectionCount: number } }>((resolve) => {
    release = resolve;
  });
  const { api } = renderRoom(
    {
      [KNOWLEDGE]: {
        status: 200,
        body: {
          agents: [
            {
              ...CURRENT_AGENT,
              archived: true,
              missingAccess: [{ userId: BRUNO.id, name: "Bruno", collections: [], hiddenCollectionCount: 1 }],
            },
          ],
        },
      },
      [`POST /api/agents/${AGENT_ID}/access-requests`]: [new Error("Connection lost"), waiting],
    },
    BRUNO,
  );
  const panel = await agentsPanel();
  expect(await within(panel).findByText("Bruno can't read 1 Collection you can't view.")).toBeVisible();
  fireEvent.click(await within(panel).findByRole("button", { name: "Request access" }));
  expect(await within(panel).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(panel).getByRole("button", { name: "Request access" }));
  const sending = within(panel).getByRole("button", { name: "Request access" });
  expect(sending).toBeDisabled();
  expect(within(sending).getByRole("status", { hidden: true })).toBeInTheDocument();
  expect(within(panel).queryByRole("alert")).toBeNull();
  release({ status: 200, body: { hiddenCollectionCount: 1 } });
  expect(await within(panel).findByText("Access requested. An Owner will review your request.")).toBeVisible();
  expect(within(panel).getByText("Unavailable in this Room")).toBeVisible();
  expect(api.bodies).toHaveLength(2);
  expect(api.bodies[0]).toEqual(api.bodies[1]);
  expect(api.bodies[0]).toEqual({ eventId: expect.any(String) });
  expect(within(panel).queryByText(/Sales playbook|Pricing/)).toBeNull();
});

// fails if: Refresh access in the panel leaves the focus behind, reads twice on a second click, or leaves text in place of the icon
it("Refresh access is an icon that keeps the focus and reads once while a read is under way", async () => {
  // The tooltip that opens on focus measures its trigger.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  let release!: (reply: { status: number; body: RoomAgentKnowledgeResponse }) => void;
  const waiting = new Promise<{ status: number; body: RoomAgentKnowledgeResponse }>((resolve) => {
    release = resolve;
  });
  const { api } = renderRoom({ [KNOWLEDGE]: [{ status: 200, body: CURRENT }, waiting] });
  const panel = await agentsPanel();
  expect(await within(panel).findByText("Bruno can't read Pricing.")).toBeVisible();
  const refresh = within(panel).getByRole("button", { name: "Refresh access" });
  expect(refresh).toHaveTextContent("");
  const reads = () => api.requests.filter((request) => request === `GET ${KNOWLEDGE}`).length;
  const before = reads();
  act(() => refresh.focus());
  fireEvent.click(refresh);
  expect(await within(panel).findByText("Reading current access…")).toBeVisible();
  expect(refresh).toHaveAttribute("aria-busy", "true");
  expect(refresh).toHaveFocus();
  fireEvent.click(refresh);
  expect(reads()).toBe(before + 1);
  release({ status: 200, body: CURRENT });
  expect(await within(panel).findByText("Bruno can't read Pricing.")).toBeVisible();
  expect(refresh).not.toHaveAttribute("aria-busy");
  expect(refresh).toHaveFocus();
});

// fails if: loading claims there are no agents, or a refreshed/revoked read keeps an obsolete reason or request
it("shows loading, current empty reasons, and revocation without keeping old access details", async () => {
  let release!: (reply: { status: number; body: RoomAgentKnowledgeResponse }) => void;
  const waiting = new Promise<{ status: number; body: RoomAgentKnowledgeResponse }>((resolve) => {
    release = resolve;
  });
  renderRoom({
    [KNOWLEDGE]: [
      waiting,
      { status: 200, body: { agents: [{ ...CURRENT_AGENT, missingAccess: [] }] } },
      { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } },
    ],
  });
  const panel = await agentsPanel();
  expect(await within(panel).findByText("Reading current access…")).toBeVisible();
  expect(within(panel).queryByText(/No agents yet/)).toBeNull();
  release({ status: 200, body: CURRENT });
  expect(await within(panel).findByText("Bruno can't read Pricing.")).toBeVisible();
  fireEvent.click(within(panel).getByRole("button", { name: "Refresh access" }));
  expect(await within(panel).findByText("No access is currently missing. The agent is still suspended.")).toBeVisible();
  expect(within(panel).getByText("Unavailable in this Room")).toBeVisible();
  expect(within(panel).queryByText(/Pricing/)).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Request access" })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Refresh access" }));
  expect(await within(panel).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  expect(within(panel).queryByText(/Pricing|No access is currently missing/)).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Request access" })).toBeNull();
});

// fails if: a partial grant needs another event, visibility/focus do not refresh, or a late read restores revoked data
it("refreshes after focus and visibility without new events and rejects an obsolete read", async () => {
  let release!: (reply: { status: number; body: RoomAgentKnowledgeResponse }) => void;
  const waiting = new Promise<{ status: number; body: RoomAgentKnowledgeResponse }>((resolve) => {
    release = resolve;
  });
  const before: RoomAgentKnowledgeResponse = {
    agents: [
      {
        ...CURRENT_AGENT,
        missingAccess: [
          {
            userId: BRUNO.id,
            name: "Bruno",
            collections: [
              { id: SALES, name: "Sales playbook" },
              { id: PRICING, name: "Pricing" },
            ],
            hiddenCollectionCount: 0,
          },
        ],
      },
    ],
  };
  const { api, live } = renderRoom({
    [KNOWLEDGE]: [
      { status: 200, body: before },
      { status: 200, body: CURRENT },
      waiting,
      { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } },
    ],
  });
  const panel = await agentsPanel();
  expect(await within(panel).findByText("Bruno can't read Sales playbook, Pricing.")).toBeVisible();
  fireEvent.focus(window);
  expect(await within(panel).findByText("Bruno can't read Pricing.")).toBeVisible();
  expect(within(panel).queryByText(/Sales playbook/)).toBeNull();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  expect(api.requests.filter((call) => call === `GET ${KNOWLEDGE}`)).toHaveLength(2);
  visibility.mockRestore();
  fireEvent(document, new Event("visibilitychange"));
  expect(await within(panel).findByText("Reading current access…")).toBeVisible();
  act(() =>
    live.latest().emit(
      "room.event",
      {
        roomId: ROOM_ID,
        event: {
          ...OLD_EVENT,
          seq: 4,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a9a2",
          type: "room.renamed",
          payload: { name: "Launch plan" },
        },
      },
      "4",
    ),
  );
  expect(await within(panel).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  await act(async () => {
    release({ status: 200, body: before });
    await waiting;
  });
  expect(within(panel).queryByText(/Pricing|Sales playbook/)).toBeNull();
  const knowledgeSignals = api.requests.flatMap((request, index) =>
    request === `GET ${KNOWLEDGE}` ? [api.signals[index]] : [],
  );
  expect(knowledgeSignals[2]?.aborted).toBe(true);
  fireEvent.click(within(panel).getByRole("button", { name: "Close Room details" }));
  fireEvent.focus(window);
  fireEvent(document, new Event("visibilitychange"));
  expect(api.requests.filter((call) => call === `GET ${KNOWLEDGE}`)).toHaveLength(4);
});

// fails if: definitive refusals keep an idempotency key or expired sessions are presented as sent requests
it("shows a definitive request refusal, then signs out on an expired session without claiming success", async () => {
  const { api, signedOut } = renderRoom(
    {
      [KNOWLEDGE]: {
        status: 200,
        body: {
          agents: [
            {
              ...CURRENT_AGENT,
              missingAccess: [{ userId: BRUNO.id, name: "Bruno", collections: [], hiddenCollectionCount: 2 }],
            },
          ],
        },
      },
      [`POST /api/agents/${AGENT_ID}/access-requests`]: [
        {
          status: 409,
          body: {
            type: "about:blank",
            title: "Nothing to request",
            status: 409,
            code: "nothing_to_request",
            detail: "You can already read everything this agent knows.",
          },
        },
        { status: 401, body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthorized" } },
      ],
    },
    BRUNO,
  );
  const panel = await agentsPanel();
  expect(await within(panel).findByText("Bruno can't read 2 Collections you can't view.")).toBeVisible();
  fireEvent.click(within(panel).getByRole("button", { name: "Request access" }));
  expect(await within(panel).findByText("You can already read everything this agent knows.")).toBeVisible();
  fireEvent.click(within(panel).getByRole("button", { name: "Request access" }));
  expect(await within(panel).findByText("Your session ended.")).toBeVisible();
  expect(signedOut()).toBe(1);
  expect(api.bodies[1]).not.toEqual(api.bodies[0]);
  expect(within(panel).queryByText(/An Owner will review/)).toBeNull();
});

// fails if: the roster matches both rows to the first agent, loses management actions, or offers a present suspended agent again
it("keeps About, Add and Remove working for distinct active and suspended agents", async () => {
  const beacon: RoomAgentKnowledgeResponse["agents"][number] = {
    ...CURRENT_AGENT,
    agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
    name: "Beacon",
    status: "active",
    missingAccess: [],
  };
  const nova = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
  const candidate = (id: string, name: string): AgentResponse => ({
    id,
    name,
    description: "",
    instructions: "Be brief.",
    model: { id: "test-small", name: "Test small" },
    reasoningLevel: "low",
    version: 1,
    archived: false,
    createdBy: { id: ADA.id, name: ADA.name },
    editedBy: { id: ADA.id, name: ADA.name },
    editReason: null,
    canManage: true,
    tools: [],
    skills: [],
    collections: [],
    hiddenCollectionCount: 0,
  });
  let release!: (reply: { status: number; body: RoomEvent }) => void;
  const waiting = new Promise<{ status: number; body: RoomEvent }>((resolve) => {
    release = resolve;
  });
  const { about } = renderRoom(
    {
      [KNOWLEDGE]: [
        { status: 200, body: { agents: [CURRENT_AGENT, beacon] } },
        { status: 200, body: { agents: [beacon] } },
        { status: 500, body: {} },
        { status: 200, body: { agents: [] } },
      ],
      "/api/agents": {
        status: 200,
        body: {
          agents: [candidate(AGENT_ID, "Atlas"), candidate(beacon.agentId, "Beacon"), candidate(nova, "Nova")],
          canCreate: true,
        },
      },
      [`DELETE /api/rooms/${ROOM_ID}/agents/${AGENT_ID}`]: waiting,
    },
    ADA,
    [{ agentId: beacon.agentId, name: "Beacon", archived: false }],
  );
  const panel = await agentsPanel();
  const atlas = await within(panel).findByRole("listitem", { name: "Atlas" });
  expect(within(atlas).getByText("Unavailable in this Room")).toBeVisible();
  const active = within(panel).getByRole("listitem", { name: "Beacon" });
  expect(within(active).queryByText("Unavailable in this Room")).toBeNull();
  expect(within(active).queryByText(/No access is currently missing/)).toBeNull();
  fireEvent.keyDown(within(active).getByRole("button", { name: "Actions for Beacon" }), { key: "Enter" });
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["About Beacon", "Remove from Room"]);
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "About Beacon" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.keyDown(within(atlas).getByRole("button", { name: "Actions for Atlas" }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "About Atlas" }));
  expect(about()).toBe(1);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.click(within(panel).getByRole("button", { name: "Add agent" }));
  expect(await within(panel).findByRole("checkbox", { name: /Nova/ })).toBeVisible();
  expect(within(panel).queryByRole("checkbox", { name: /^(Atlas|Beacon)\b/ })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Back" }));
  await waitFor(() => expect(within(panel).getByRole("button", { name: "Add agent" })).toHaveFocus());
  const remove = within(await within(panel).findByRole("listitem", { name: "Atlas" })).getByRole("button", {
    name: "Actions for Atlas",
  });
  expect(remove).toBeEnabled();
  fireEvent.keyDown(remove, { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove from Room" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Atlas from Launch plan?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(remove).toBeDisabled();
  release({
    status: 200,
    body: {
      ...OLD_EVENT,
      seq: 4,
      eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a9a2",
      type: "agent.removed",
      payload: { agentId: AGENT_ID, name: "Atlas" },
    },
  });
  await within(panel).findByRole("listitem", { name: "Beacon" });
  expect(await within(panel).findByText("1 agent", { exact: false })).toBeVisible();
  expect(within(panel).queryByRole("listitem", { name: "Atlas" })).toBeNull();
  await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Remove Atlas from Launch plan?" })).toBeNull());
  await waitFor(() =>
    expect(within(panel).getByRole("button", { name: "Refresh access" })).not.toHaveAttribute("aria-busy"),
  );
  fireEvent.click(within(panel).getByRole("button", { name: "Refresh access" }));
  expect(await within(panel).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  expect(within(panel).getByRole("listitem", { name: "Beacon" })).toBeVisible();
  fireEvent.click(within(panel).getByRole("button", { name: "Refresh access" }));
  expect(await within(panel).findByText("No agents yet. Add one to make it available to mention.")).toBeVisible();
  expect(within(panel).queryByRole("listitem", { name: "Beacon" })).toBeNull();
});

// fails if: missing names and hidden counts are not combined, or a zero-count self row enables an invented request
it("combines readable and hidden missing knowledge and offers no request when the viewer has no missing count", async () => {
  renderRoom({
    [KNOWLEDGE]: {
      status: 200,
      body: {
        agents: [
          {
            ...CURRENT_AGENT,
            missingAccess: [
              {
                userId: BRUNO.id,
                name: "Bruno",
                collections: [{ id: SALES, name: "Sales playbook" }],
                hiddenCollectionCount: 1,
              },
              { userId: ADA.id, name: "Ada", collections: [], hiddenCollectionCount: 0 },
            ],
          },
        ],
      },
    },
  });
  const panel = await agentsPanel();
  expect(
    await within(panel).findByText("Bruno can't read Sales playbook and 1 Collection you can't view."),
  ).toBeVisible();
  expect(within(panel).queryByText("Ada can't read .")).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Request access" })).toBeNull();
});

// fails if: concurrent uncertain requests for different agents share their idempotency key
it("keeps uncertain request identities separate for two suspended agents", async () => {
  const beacon = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
  const missing = [{ userId: BRUNO.id, name: "Bruno", collections: [], hiddenCollectionCount: 1 }];
  const { api } = renderRoom(
    {
      [KNOWLEDGE]: {
        status: 200,
        body: {
          agents: [
            { ...CURRENT_AGENT, missingAccess: missing },
            { ...CURRENT_AGENT, agentId: beacon, name: "Beacon", missingAccess: missing },
          ],
        },
      },
      [`POST /api/agents/${AGENT_ID}/access-requests`]: [
        new Error("Unknown answer"),
        { status: 200, body: { hiddenCollectionCount: 1 } },
      ],
      [`POST /api/agents/${beacon}/access-requests`]: new Error("Unknown answer"),
    },
    BRUNO,
  );
  const panel = await agentsPanel();
  const atlas = await within(panel).findByRole("listitem", { name: "Atlas" });
  const other = within(panel).getByRole("listitem", { name: "Beacon" });
  fireEvent.click(within(atlas).getByRole("button", { name: "Request access" }));
  await within(atlas).findByRole("alert");
  fireEvent.click(within(other).getByRole("button", { name: "Request access" }));
  await within(other).findByRole("alert");
  fireEvent.click(within(atlas).getByRole("button", { name: "Request access" }));
  await within(atlas).findByText("Access requested. An Owner will review your request.");
  expect(api.bodies[0]).not.toEqual(api.bodies[1]);
  expect(api.bodies[2]).toEqual(api.bodies[0]);
});

async function requestingMember() {
  let release!: (reply: { status: number; body: { hiddenCollectionCount: number } }) => void;
  const waiting = new Promise<{ status: number; body: { hiddenCollectionCount: number } }>((resolve) => {
    release = resolve;
  });
  renderRoom(
    {
      [KNOWLEDGE]: {
        status: 200,
        body: {
          agents: [
            {
              ...CURRENT_AGENT,
              missingAccess: [{ userId: BRUNO.id, name: "Bruno", collections: [], hiddenCollectionCount: 1 }],
            },
          ],
        },
      },
      [`POST /api/agents/${AGENT_ID}/access-requests`]: waiting,
    },
    BRUNO,
  );
  await waitFor(() =>
    expect(screen.getByRole("log", { name: "Conversation" })).toHaveTextContent("Atlas is suspended"),
  );
  const panel = await agentsPanel();
  const button = await within(panel).findByRole("button", { name: "Request access" });
  return { panel, button, release };
}

// fails if: disabling/removing the focused request control strands focus on BODY and Escape cannot close the panel
it("keeps request focus in the panel after success so Escape closes it", async () => {
  const { panel, button, release } = await requestingMember();
  button.focus();
  expect(button).toHaveFocus();
  fireEvent.click(button);
  release({ status: 200, body: { hiddenCollectionCount: 1 } });
  await within(panel).findByText("Access requested. An Owner will review your request.");
  expect(panel.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toHaveAccessibleName("Access for Atlas");
  expect(document.activeElement).toHaveAttribute("tabindex", "-1");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  await waitFor(() => expect(screen.getByRole("button", { name: "Launch plan" })).toHaveFocus());
});

// fails if: a request claims focus it did not own, or its later completion steals a different control the person chose
it.each([true, false])("keeps the person's later focus choice when the request started focused=%s", async (focused) => {
  const { panel, button, release } = await requestingMember();
  const message = screen.getByRole("textbox", { name: "Message" });
  if (focused) button.focus();
  else message.focus();
  fireEvent.click(button);
  if (!focused) expect(message).toHaveFocus();
  const close = within(panel).getByRole("button", { name: "Close Room details" });
  close.focus();
  release({ status: 200, body: { hiddenCollectionCount: 1 } });
  await within(panel).findByText("Access requested. An Owner will review your request.");
  expect(close).toHaveFocus();
});
