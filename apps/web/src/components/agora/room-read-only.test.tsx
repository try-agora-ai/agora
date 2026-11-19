import { JoinRoomBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const OLGA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9",
  name: "Olga Prado",
  email: "olga@example.com",
  photoVersion: null,
};
const ADA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA_ID, name: "Ada Lovelace", role: "admin" as const },
    { userId: BEA_ID, name: "Bea Souza", role: "member" as const },
  ],
};
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const JOIN = `POST /api/rooms/${ROOM_ID}/join`;
const message = (seq: number, authorId: string, text: string) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: authorId },
  payload: { text },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const joined = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "member.added",
  author: { type: "user", id: OLGA.id },
  payload: { userId: OLGA.id, name: OLGA.name },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const HISTORY = { status: 200, body: { events: [message(1, ADA_ID, "Launch is on Friday")], lastSeq: 1 } };

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user = OLGA, room = ROOM) {
  const api = fakeApiFetch(routes);
  const live = fakeRealtime();
  const removed: string[] = [];
  const joinedRooms: string[] = [];
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(room, user.id)}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => removed.push(room.id)}
      onJoined={() => joinedRooms.push(room.id)}
    />,
  );
  return { ...api, live, removed, joinedRooms };
}

async function openMembers() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  return screen.getByRole("complementary", { name: "Room details" });
}

const readOnlyBar = () => screen.getByRole("region", { name: "Read-only" });

// fails if: an Owner who is not a member gets the composer, or the band with Join Room is missing
it("an Owner who is not a member reads the history with the Read-only band and Join Room instead of the composer", async () => {
  renderRoom({ [EVENTS]: HISTORY });

  expect(await screen.findByText("Launch is on Friday")).toBeVisible();
  expect(readOnlyBar()).toHaveTextContent(
    "Read-only·You're reading as a workspace Owner. Join to write and be mentioned.Join Room",
  );
  expect(within(readOnlyBar()).getByRole("button", { name: "Join Room" })).toBeEnabled();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

// fails if: the reading Owner shows among the members, gets an action on a row, or the notice is missing
it("the Members panel of a reading Owner lists only the members, without actions, under the notice", async () => {
  renderRoom({ [EVENTS]: HISTORY });

  const panel = await openMembers();

  expect(
    within(panel)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["ALAda LovelaceAdmin", "BSBea SouzaMember"]);
  expect(within(panel).queryByRole("button", { name: /Actions for/ })).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Add people" })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  expect(within(panel).getByText("Workspace Owners can read this conversation.")).toBeVisible();
});

// fails if: a member of the Room does not see that Owners can read it, or the notice says who opened it
it("a member of the Room sees the notice that workspace Owners can read the conversation", async () => {
  const bea = { id: BEA_ID, name: "Bea Souza", email: "bea@example.com", photoVersion: null };
  renderRoom({ [EVENTS]: HISTORY }, bea);

  const panel = await openMembers();

  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  expect(within(panel).getByRole("region", { name: "Access" })).toHaveTextContent(
    "Workspace Owners can read this conversation.",
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Read-only" })).toBeNull();
});

// fails if: Join Room does not send the Owner's own entry, or after it the Owner still cannot write, is not a Member,
// or the conversation does not say they joined
it("Join Room makes the Owner a Member: the composer comes back, the panel lists them and the conversation says so", async () => {
  const api = renderRoom({ [EVENTS]: HISTORY, [JOIN]: { status: 201, body: joined(2) } });
  await screen.findByText("Launch is on Friday");

  fireEvent.click(within(readOnlyBar()).getByRole("button", { name: "Join Room" }));

  expect(await screen.findByText("Olga Prado joined")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Read-only" })).toBeNull();
  expect(JoinRoomBody.safeParse(api.bodies.at(-1)).success).toBe(true);
  expect(api.joinedRooms).toEqual([ROOM_ID]);
  const panel = await openMembers();
  expect(
    within(panel)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["ALAda LovelaceAdmin", "BSBea SouzaMember", "OPOlga Prado (you)Member"]);
  // Inside a Room the roles are only Admin and Member; "Owner" is a role of the workspace (#21).
  expect(within(panel).queryByText("Owner", { exact: true })).toBeNull();
});

// fails if: the band does not show that the entry is on its way, or lets it be sent twice
it("while Join Room is on its way the band says Joining… and the button waits", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  renderRoom({ [EVENTS]: HISTORY, [JOIN]: answer.promise });
  await screen.findByText("Launch is on Friday");

  fireEvent.click(within(readOnlyBar()).getByRole("button", { name: "Join Room" }));

  expect(await within(readOnlyBar()).findByRole("button", { name: "Joining…" })).toBeDisabled();
  await act(async () => answer.resolve({ status: 201, body: joined(2) }));
  expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();
});

// fails if: a failed Join Room leaves the Owner without knowing it failed, or without a way to try again
it("a Join Room that fails says so in the band and can be tried again", async () => {
  renderRoom({ [EVENTS]: HISTORY, [JOIN]: [new TypeError("offline"), { status: 201, body: joined(2) }] });
  await screen.findByText("Launch is on Friday");

  fireEvent.click(within(readOnlyBar()).getByRole("button", { name: "Join Room" }));

  expect(await within(readOnlyBar()).findByText("Couldn't join. Try again.")).toBeVisible();
  fireEvent.click(within(readOnlyBar()).getByRole("button", { name: "Join Room" }));
  expect(await screen.findByText("Olga Prado joined")).toBeVisible();
});

// fails if: a new message does not reach the reading Owner live
it("a reading Owner receives new messages live", async () => {
  const { live } = renderRoom({ [EVENTS]: HISTORY });
  await screen.findByText("Launch is on Friday");
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() => source.emit("room.event", { roomId: ROOM_ID, event: message(2, BEA_ID, "Dates checked") }, "2"));

  expect(await screen.findByText("Dates checked")).toBeVisible();
});
