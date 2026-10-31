import type { RoomResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #420: one "Room settings" panel with the Room's name, People, Agents, Collections, Access and Leave; the controls
// follow the flags the API decides, never a role worked out here.

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza", email: "bea@example.com" };
const OLGA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7", name: "Olga Prado", email: "olga@example.com" };
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const NO_FLAGS = { canRename: false, canManageMembers: false, canManageAgents: false, canManageCollections: false };
const ALL_FLAGS = { canRename: true, canManageMembers: true, canManageAgents: true, canManageCollections: true };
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
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
  });
  const live = fakeRealtime();
  render(
    <RoomView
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

const panel = () => screen.findByRole("complementary", { name: "Room settings" });
const controls = (within_: HTMLElement) =>
  ["Rename Room", "Add people", "Add agent", "Add Collection"].filter(
    (name) => within(within_).queryByRole("button", { name }) !== null,
  );

// fails if: the Room's name does not open the panel, or an admin is not offered what the flags allow
it("the Room's name opens Room settings, where an admin renames, adds people, agents and Collections", async () => {
  renderRoom(ADA, ALL_FLAGS);

  fireEvent.click(await screen.findByRole("button", { name: "Launch plan" }));

  const settings = await panel();
  expect(within(settings).getByRole("heading", { name: "Launch plan" })).toBeTruthy();
  expect(within(settings).getByText("2 people · 0 agents · 0 Collections")).toBeTruthy();
  expect(controls(settings)).toEqual(["Rename Room", "Add people", "Add agent", "Add Collection"]);
});

// fails if: a member is offered an admin's controls
it("a member sees the panel without Rename Room or any Add", async () => {
  renderRoom(BEA, NO_FLAGS);

  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));

  const settings = await panel();
  expect(controls(settings)).toEqual([]);
  expect(within(settings).getByText("Only Room admins add and remove Collections.")).toBeTruthy();
  expect(within(settings).getByRole("button", { name: "Leave Room" })).toBeTruthy();
});

// fails if: the panel works out the role from the members instead of following the flags of the API
it("an admin among the members whose flags the API answers false sees no control", async () => {
  renderRoom(ADA, NO_FLAGS);

  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));

  expect(controls(await panel())).toEqual([]);
});

// fails if: the address does not open the panel at its section
it("the address with panel=settings and a section opens the panel there", async () => {
  window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=collections`);
  renderRoom(BEA, NO_FLAGS);

  const settings = await panel();
  expect(within(settings).getByRole("button", { name: "Collections" })).toHaveAttribute("aria-current", "location");
});

// fails if: an Owner who only reads is not offered to join, or is offered to leave
it("an Owner who only reads sees the panel read-only, with Join Room", async () => {
  renderRoom(OLGA, NO_FLAGS);

  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));

  const settings = await panel();
  expect(within(settings).getByText("Read-only · Workspace Owner")).toBeTruthy();
  expect(within(settings).getByRole("button", { name: "Join Room" })).toBeTruthy();
  expect(within(settings).queryByRole("button", { name: "Leave Room" })).toBeNull();
  expect(controls(settings)).toEqual([]);
});

// fails if: the panel takes the place of the conversation, or a change of members does not show while it is open
it("the lines of a change of members join the conversation while the panel is open", async () => {
  const live = renderRoom(ADA, ALL_FLAGS);
  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));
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
  const gear = await screen.findByRole("button", { name: "Room settings" });

  fireEvent.click(gear);
  fireEvent.click(within(await panel()).getByRole("button", { name: "Close Room settings" }));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room settings" })).toBeNull());
  expect(document.activeElement).toBe(gear);

  const name = screen.getByRole("button", { name: "Launch plan" });
  fireEvent.click(name);
  fireEvent.keyDown(await panel(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room settings" })).toBeNull());
  expect(document.activeElement).toBe(name);
});

// fails if: a panel opened by the address leaves the focus on the page when it closes
it.each(["X", "Esc"])("opened by the address, closing with %s gives the focus to the gear", async (how) => {
  window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=people`);
  renderRoom(BEA, NO_FLAGS);

  const settings = await panel();
  if (how === "X") fireEvent.click(within(settings).getByRole("button", { name: "Close Room settings" }));
  else fireEvent.keyDown(settings, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Room settings" })).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Room settings" }));
});

// fails if: Esc in the name field closes the panel, or keeps the name being typed
it("Esc in the Room name field cancels the rename and keeps the panel open where it was", async () => {
  window.history.replaceState(null, "", `/rooms/${ROOM_ID}?panel=settings&section=collections`);
  renderRoom(ADA, ALL_FLAGS);
  const settings = await panel();
  fireEvent.click(within(settings).getByRole("button", { name: "Rename Room" }));
  const field = within(settings).getByRole("textbox", { name: "Room name" });
  fireEvent.change(field, { target: { value: "Something else" } });

  fireEvent.keyDown(field, { key: "Escape" });

  expect(within(settings).queryByRole("textbox", { name: "Room name" })).toBeNull();
  expect(within(settings).getByRole("heading", { name: "Launch plan" })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Room settings" })).toBe(settings);
  expect(within(settings).getByRole("button", { name: "Collections" })).toHaveAttribute("aria-current", "location");
});
