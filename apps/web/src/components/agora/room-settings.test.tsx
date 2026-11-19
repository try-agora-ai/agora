import type { RoomResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { RoomView } from "./room-view.tsx";

// #420: one "Room settings" panel with the Room's name, People, Agents, Knowledge, Access and Leave; the controls
// follow the flags the API decides, never a role worked out here.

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
const OLGA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7",
  name: "Olga Prado",
  email: "olga@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const NO_FLAGS = { canRename: false, canManageMembers: false, canManageAgents: false };
const ALL_FLAGS = { canRename: true, canManageMembers: true, canManageAgents: true };
const ROOM = {
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
  agents: [],
};
const added = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "member.added",
  author: { type: "user", id: ADA.id },
  payload: { userId: OLGA.id, name: OLGA.name },
  createdAt: "2026-10-02T10:00:00.000Z",
});

function renderRoom(user: typeof ADA, flags: Pick<RoomResponse, keyof typeof NO_FLAGS>) {
  const api = fakeApiFetch({
    [EVENTS]: { status: 200, body: { events: [], lastSeq: 0 } },
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{ ...ROOM, ...flags }}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return live;
}

// jsdom has no ResizeObserver; closing gives the focus back to the panel icon, whose tooltip measures its arrow with one.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
});

const panel = () => screen.findByRole("complementary", { name: "Room details" });
const controls = (within_: HTMLElement) =>
  ["Rename Room", "Add people", "Add agent", "Add Collection"].filter(
    (name) => within(within_).queryByRole("button", { name }) !== null,
  );

// fails if: the Room's name does not open the panel, or an admin is not offered what the flags allow
// #758 (ADR-0082): Knowledge has no Add, the agents bring the Room's Collections.
it("the Room's name opens Room settings, where an admin renames and adds people and agents", async () => {
  renderRoom(ADA, ALL_FLAGS);

  fireEvent.click(await screen.findByRole("button", { name: "Launch plan" }));

  const settings = await panel();
  expect(within(settings).getByRole("heading", { name: "Launch plan" })).toBeTruthy();
  expect(within(settings).getByText("2 people · 0 agents · 0 Collections")).toBeTruthy();
  expect(controls(settings)).toEqual(["Add people"]);
  for (const [section, expected] of [
    ["Agents", ["Add agent"]],
    ["Knowledge", []],
    ["Settings", ["Rename Room"]],
  ] as const) {
    fireEvent.click(within(settings).getByRole("button", { name: section }));
    expect(controls(settings)).toEqual(expected);
  }
});

// fails if: a member is offered an admin's controls
it("a member sees the panel without Rename Room or any Add", async () => {
  renderRoom(BEA, NO_FLAGS);

  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));

  const settings = await panel();
  expect(controls(settings)).toEqual([]);
  fireEvent.click(within(settings).getByRole("button", { name: "Settings" }));
  expect(within(settings).getByRole("button", { name: "Leave Room" })).toBeTruthy();
});

// fails if: the panel works out the role from the members instead of following the flags of the API
it("an admin among the members whose flags the API answers false sees no control", async () => {
  renderRoom(ADA, NO_FLAGS);

  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));

  expect(controls(await panel())).toEqual([]);
});

// fails if: the address does not open the panel at its section
it("the address with panel=settings and a section opens the panel there", async () => {
  window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=collections`);
  renderRoom(BEA, NO_FLAGS);

  const settings = await panel();
  expect(within(settings).getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-current", "location");
});

// fails if: an Owner who only reads is not offered to join, or is offered to leave
it("an Owner who only reads sees the panel read-only, with Join Room", async () => {
  renderRoom(OLGA, NO_FLAGS);

  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));

  const settings = await panel();
  expect(within(settings).getByText("Read-only · Workspace Owner")).toBeTruthy();
  expect(within(settings).getByRole("button", { name: "Join Room" })).toBeTruthy();
  expect(within(settings).queryByRole("button", { name: "Leave Room" })).toBeNull();
  expect(controls(settings)).toEqual([]);
});

// fails if: the panel takes the place of the conversation, or a change of members does not show while it is open
it("the lines of a change of members join the conversation while the panel is open", async () => {
  const live = renderRoom(ADA, ALL_FLAGS);
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  await panel();

  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() => source.emit("room.event", { roomId: ROOM_ID, event: added(1) }, "1"));

  expect(await screen.findByRole("note")).toHaveTextContent("Ada Lovelace added Olga Prado");
  expect(within(await panel()).getByText("Olga Prado")).toBeTruthy();
});

// fails if: closing the panel drops the focus on the page instead of the trigger that opened it
it("closing with the X or Esc gives the focus back to what opened the panel", async () => {
  renderRoom(BEA, NO_FLAGS);
  const gear = await screen.findByRole("button", { description: "Open Room details" });

  fireEvent.click(gear);
  fireEvent.click(within(await panel()).getByRole("button", { name: "Close Room details" }));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(gear));

  const name = screen.getByRole("button", { name: "Launch plan" });
  fireEvent.click(name);
  fireEvent.keyDown(await panel(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(name));
});

// fails if: a panel opened by the address leaves the focus on the page when it closes
it.each(["X", "Esc"])("opened by the address, closing with %s gives the focus to the Room name", async (how) => {
  window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=people`);
  renderRoom(BEA, NO_FLAGS);

  const settings = await panel();
  if (how === "X") fireEvent.click(within(settings).getByRole("button", { name: "Close Room details" }));
  else fireEvent.keyDown(settings, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { description: "Open Room details" })),
  );
});

// fails if: the panel icon does not open at People and close with the address following, or leaves no state on the name
it("the panel icon opens Room details at People and closes them, with the address following", async () => {
  renderRoom(BEA, NO_FLAGS);
  const icon = await screen.findByRole("button", { name: "Room details" });
  expect(icon).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(icon);

  const settings = await panel();
  expect(within(settings).getByRole("button", { name: "People" })).toHaveAttribute("aria-current", "location");
  expect(window.location.search).toBe("?panel=settings&section=people");
  expect(icon).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "Launch plan" })).toHaveAttribute("aria-expanded", "true");

  fireEvent.click(icon);

  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  expect(window.location.search).toBe("");
  expect(icon).toHaveAttribute("aria-expanded", "false");
});

// fails if: the icon that closed the panel sends the focus away from itself, to the name that opened it or to the page
it.each(["the name", "the address"])("opened by %s, closing with the panel icon leaves the focus on it", async (by) => {
  if (by === "the address") window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=people`);
  renderRoom(BEA, NO_FLAGS);
  const icon = await screen.findByRole("button", { name: "Room details" });
  if (by === "the name") fireEvent.click(screen.getByRole("button", { name: "Launch plan" }));
  await panel();

  fireEvent.click(icon);

  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(icon));
});

// fails if: opened by the icon, the X or Esc drop the focus instead of giving it back to the icon
it.each(["X", "Esc"])("opened by the panel icon, closing with %s gives the focus back to it", async (how) => {
  renderRoom(BEA, NO_FLAGS);
  const icon = await screen.findByRole("button", { name: "Room details" });
  fireEvent.click(icon);
  const settings = await panel();

  if (how === "X") fireEvent.click(within(settings).getByRole("button", { name: "Close Room details" }));
  else fireEvent.keyDown(settings, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(icon));
});

// fails if: the header control is drawn or named as a second X beside the panel's
it("with the panel open, the only control named to close it is the panel's X", async () => {
  renderRoom(BEA, NO_FLAGS);
  const icon = await screen.findByRole("button", { name: "Room details" });
  fireEvent.click(icon);
  const settings = await panel();

  const close = within(settings).getByRole("button", { name: "Close Room details" });
  expect(screen.getAllByRole("button", { name: "Close Room details" })).toEqual([close]);
  expect(close.querySelector("svg")?.innerHTML).toBeTruthy();
  expect(icon.querySelector("svg")?.innerHTML).not.toBe(close.querySelector("svg")?.innerHTML);
});

// fails if: Esc in the name field closes the panel, or keeps the name being typed
it("Esc in the Room name field cancels the rename and keeps the panel open where it was", async () => {
  window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=collections`);
  renderRoom(ADA, ALL_FLAGS);
  const settings = await panel();
  fireEvent.click(within(settings).getByRole("button", { name: "Settings" }));
  fireEvent.click(within(settings).getByRole("button", { name: "Rename Room" }));
  const field = within(settings).getByRole("textbox", { name: "Room name" });
  fireEvent.change(field, { target: { value: "Something else" } });

  fireEvent.keyDown(field, { key: "Escape" });

  expect(within(settings).queryByRole("textbox", { name: "Room name" })).toBeNull();
  expect(within(settings).getByRole("heading", { name: "Launch plan" })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Room details" })).toBe(settings);
  expect(within(settings).getByRole("button", { name: "Settings" })).toHaveAttribute("aria-current", "location");
});

// #635: what the approved screen (#419) has and #420 left out.
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const SALES = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";

function renderFull(user: typeof ADA, flags: Pick<RoomResponse, keyof typeof NO_FLAGS>) {
  const api = fakeApiFetch({
    [EVENTS]: { status: 200, body: { events: [], lastSeq: 0 } },
    [`/api/rooms/${ROOM_ID}/agent-knowledge`]: {
      status: 200,
      body: { agents: [{ agentId: ATLAS, name: "Atlas", archived: false, status: "active", missingAccess: [] }] },
    },
    [COLLECTIONS.replace(/collections$/, "knowledge")]: {
      status: 200,
      body: {
        brought: [{ collectionId: SALES, agentIds: [ATLAS] }],
        required: [{ collectionId: SALES, name: "Sales playbook" }],
      },
    },
    [COLLECTIONS]: {
      status: 200,
      body: {
        collections: [{ id: SALES, name: "Sales playbook", linkedBy: ADA.id, linkedAt: "2026-10-02T10:00:00.000Z" }],
      },
    },
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{ ...ROOM, agents: [{ agentId: ATLAS, name: "Atlas", archived: false }], ...flags }}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onOpenAgents={() => undefined}
    />,
  );
  return live;
}

// fails if: the faces of who is online do not open Room settings, or open it somewhere else than People
it("the online faces in the header open Room settings at People, also from another section", async () => {
  const live = renderFull(ADA, NO_FLAGS);
  await screen.findByRole("button", { description: "Open Room details" });
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() => source.emit("room.presence", { roomId: ROOM_ID, present: [ADA.id, BEA.id] }));

  fireEvent.click(await screen.findByRole("button", { name: "View members: Bea Souza online" }));
  const settings = await panel();
  const nav = within(settings).getByRole("navigation", { name: "Room details sections" });
  expect(within(nav).getByRole("button", { name: "People" })).toHaveAttribute("aria-current", "location");

  fireEvent.click(within(nav).getByRole("button", { name: "Agents" }));
  fireEvent.click(screen.getByRole("button", { name: "View members: Bea Souza online" }));
  expect(within(nav).getByRole("button", { name: "People" })).toHaveAttribute("aria-current", "location");
});

// fails if: an agent row lacks its information or offers Remove from Room without the flag, or a Collection row of the
// Knowledge offers to remove it from the Room (#758)
it.each([
  ["an admin with the flags", ADA, ALL_FLAGS, ["About Atlas", "Remove from Room"]],
  ["a member without them", BEA, NO_FLAGS, ["About Atlas"]],
])("%s sees each agent's About and, only with the flag, Remove from Room", async (_who, user, flags, inMenu) => {
  renderFull(user, flags);
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  const settings = await panel();
  fireEvent.click(within(settings).getByRole("button", { name: "Agents" }));
  const agents = within(settings).getByRole("region", { name: "Agents" });
  fireEvent.keyDown(await within(agents).findByRole("button", { name: "Actions for Atlas" }), { key: "Enter" });
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(inMenu);
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "About Atlas" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  const actions = (section: HTMLElement) =>
    within(section)
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label"))
      .filter((name) => name !== null && /^(About|Remove)/.test(name));
  fireEvent.click(within(settings).getByRole("button", { name: "Knowledge" }));
  const collections = within(settings).getByRole("region", { name: "Knowledge" });
  await within(await within(collections).findByRole("region", { name: "Atlas" })).findByText("Sales playbook");
  expect(actions(collections)).toEqual([]);
});

// #422: Tools and Access, read only, from the Room's own reading of its Tools.
const LINEAR = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const DRIVE = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
const NOTION = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e3";
const toolOf = (id: string, name: string, filtered: "needs_reconnecting" | "audience_not_in_room" | null) => ({
  id,
  name,
  agents: [{ id: ATLAS, name: "Atlas" }],
  read: 2,
  needsApproval: 1,
  filtered,
});

function renderTools(
  user: typeof ADA,
  body: { tools: ReturnType<typeof toolOf>[]; canManageTools: boolean },
  members = ROOM.members,
) {
  const api = fakeApiFetch({
    [EVENTS]: { status: 200, body: { events: [], lastSeq: 0 } },
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    [`/api/rooms/${ROOM_ID}/tools`]: { status: 200, body },
  });
  const opened: string[] = [];
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{ ...ROOM, members, ...NO_FLAGS }}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onOpenTools={() => opened.push("tools")}
    />,
  );
  return opened;
}

// fails if: the Tools section leaves out a Tool, shows a filtered one as usable or without its reason, or offers
// Manage in Library → Tools to who may not
it.each([
  ["the Owner", true],
  ["a member", false],
])("%s sees the Room's Tools, the filtered ones with the reason, and the rule of approvals", async (_who, owner) => {
  const opened = renderTools(ADA, {
    canManageTools: owner,
    tools: [
      toolOf(LINEAR, "Linear", null),
      toolOf(DRIVE, "Drive", "needs_reconnecting"),
      toolOf(NOTION, "Notion", "audience_not_in_room"),
    ],
  });
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  fireEvent.click(within(await panel()).getByRole("button", { name: "Tools" }));
  const tools = within(await panel()).getByRole("region", { name: "Tools" });

  await within(tools).findByText("Linear");
  expect(
    within(tools)
      .getAllByRole("listitem")
      .map((row) => [row.getAttribute("aria-label"), row.textContent]),
  ).toEqual([
    ["Linear", "LinearAtlas2 Read1 Needs approval"],
    ["Drive", "DriveAtlas2 Read1 Needs approvalDrive needs reconnecting."],
    ["Notion", "NotionAtlas2 Read1 Needs approvalNotion serves a Collection none of its agents here knows."],
  ]);
  expect(
    within(tools).getByText(
      "Any active member of this Room can approve or decline an action, except one made with a person's own account, which only that person decides. Requests expire after 24 h.",
    ),
  ).toBeVisible();
  const manage = within(tools).queryByRole("button", { name: "Manage in Library → Tools" });
  expect(manage !== null).toBe(owner);
  if (manage) fireEvent.click(manage);
  expect(opened).toEqual(owner ? ["tools"] : []);
});

// fails if: the Access section says someone is suspended when no one is, or leaves it out when someone is
it.each([
  ["no one suspended", ROOM.members, null],
  [
    "one member suspended",
    [...ROOM.members, { userId: OLGA.id, name: OLGA.name, role: "member" as const, status: "suspended" as const }],
    "1 person is suspended. They come back on their own when an Owner gives access again.",
  ],
])("the Access section with %s", async (_case, members, line) => {
  renderTools(ADA, { canManageTools: true, tools: [] }, members);
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  fireEvent.click(within(await panel()).getByRole("button", { name: "Settings" }));
  const access = within(await panel()).getByRole("region", { name: "Access" });

  expect(within(access).getByText("Workspace Owners can read this conversation.")).toBeVisible();
  expect(within(access).getByText("Each opening is recorded.")).toBeVisible();
  expect(within(access).queryByText(/is suspended|are suspended/)?.textContent ?? null).toBe(line);
});

// fails if: details repeats every section or offers lifecycle actions outside Settings
it("Room details shows one destination at a time and keeps lifecycle actions in Settings", async () => {
  renderRoom(ADA, ALL_FLAGS);
  fireEvent.click(await screen.findByRole("button", { name: "Launch plan" }));
  const details = await screen.findByRole("complementary", { name: "Room details" });
  const nav = within(details).getByRole("navigation", { name: "Room details sections" });
  expect(within(details).queryByRole("button", { name: "Back to Room details" })).toBeNull();
  expect(
    within(nav)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["People", "Agents", "Knowledge", "Tools", "Settings"]);
  expect(
    within(details)
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-label")),
  ).toEqual(["People"]);
  expect(within(details).queryByRole("button", { name: "Rename Room" })).toBeNull();
  expect(within(details).queryByRole("button", { name: "Leave Room" })).toBeNull();
  fireEvent.keyDown(within(details).getByRole("button", { name: "Actions for Ada Lovelace (you)" }), { key: "Enter" });
  expect(screen.getByRole("menu")).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Leave Room" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(within(nav).getByRole("button", { name: "Settings" }));
  expect(within(details).queryByRole("region", { name: "People" })).toBeNull();
  expect(within(details).getByRole("button", { name: "Rename Room" })).toBeVisible();
  expect(within(details).getByRole("button", { name: "Leave Room" })).toBeDisabled();
  expect(
    within(details).getByText("Launch plan needs at least one admin. Make someone else an admin first."),
  ).toBeVisible();
});

// fails if: an unfinished rename leaks into People when the person leaves Settings
it("a rename draft stays in Settings when navigating to People and back", async () => {
  renderRoom(ADA, ALL_FLAGS);
  fireEvent.click(await screen.findByRole("button", { name: "Launch plan" }));
  const details = await panel();
  fireEvent.click(within(details).getByRole("button", { name: "Settings" }));
  fireEvent.click(within(details).getByRole("button", { name: "Rename Room" }));
  fireEvent.change(within(details).getByRole("textbox", { name: "Room name" }), { target: { value: "A draft" } });
  fireEvent.click(within(details).getByRole("button", { name: "People" }));
  expect(within(details).queryByRole("textbox", { name: "Room name" })).toBeNull();
  expect(within(details).getByRole("heading", { name: "Launch plan" })).toBeVisible();
  fireEvent.click(within(details).getByRole("button", { name: "Settings" }));
  expect(within(details).getByRole("textbox", { name: "Room name" })).toHaveValue("A draft");
});

// jsdom has no viewport layout. Evaluate the stylesheet's real narrow-screen rules for this component test.
function applyNarrowScreenRules(rules: CSSRuleList) {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSMediaRule && rule.conditionText === "(width < 80rem)") rule.media.mediaText = "all";
    if (rule instanceof CSSMediaRule || rule instanceof CSSStyleRule) applyNarrowScreenRules(rule.cssRules);
  }
}

// fails if: the narrow-screen details panel leaves the conversation visible, or closing keeps it hidden
it("a narrow screen replaces the visible conversation with Room details and restores it on close", async () => {
  applyAppStyles();
  for (const sheet of Array.from(document.styleSheets)) applyNarrowScreenRules(sheet.cssRules);
  renderRoom(ADA, ALL_FLAGS);
  const conversation = await screen.findByRole("log", { name: "Conversation" });
  expect(getComputedStyle(conversation.parentElement ?? conversation).display).toBe("flex");
  fireEvent.click(screen.getByRole("button", { name: "Launch plan" }));
  expect(getComputedStyle(conversation.parentElement ?? conversation).display).toBe("none");
  fireEvent.click(within(await panel()).getByRole("button", { name: "Close Room details" }));
  expect(getComputedStyle(conversation.parentElement ?? conversation).display).toBe("flex");
});
