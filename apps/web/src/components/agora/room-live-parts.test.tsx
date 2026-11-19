import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #467: who is present and who is typing reach the parts that show them, read by each: the header's faces, Room
// settings' People and the typing line of the composer.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b2";
const CID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b3";
const STRANGER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA, name: "Bea Souza", role: "member" as const },
    { userId: CID, name: "Cid Prado", role: "member" as const },
  ],
};

async function openRoom() {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    [`/api/rooms/${ROOM_ID}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_ID}/collections`]: { status: 200, body: { collections: [] } },
    [`/api/rooms/${ROOM_ID}/tools`]: { status: 200, body: { tools: [] } },
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

const faces = () => {
  const button = screen.queryByRole("button", { name: /^View members:/ });
  return button ? [...button.querySelectorAll("[title]")].map((face) => face.getAttribute("title")) : [];
};

// fails if: the header shows the person themself or someone not present, or keeps a face once nobody else is
it("the header shows who else is present, never the person themself nor who is not", async () => {
  const source = await openRoom();

  act(() => source.emit("room.presence", { roomId: ROOM_ID, present: [ADA.id, BEA] }));
  expect(faces()).toEqual(["Bea Souza"]);
  act(() => source.emit("room.presence", { roomId: ROOM_ID, present: [ADA.id] }));

  expect(screen.queryByRole("button", { name: /^View members:/ })).toBeNull();
});

// fails if: Room settings' People does not mark who is present, or marks who is not
it("Room settings' People marks who is present online, and only them", async () => {
  const source = await openRoom();
  act(() => source.emit("room.presence", { roomId: ROOM_ID, present: [ADA.id, BEA] }));

  fireEvent.click(screen.getByRole("button", { description: "Open Room details" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });

  expect(
    within(within(panel).getByRole("listitem", { name: /Bea Souza/ })).getByRole("img", { name: "Online" }),
  ).toBeVisible();
  expect(
    within(within(panel).getByRole("listitem", { name: /Cid Prado/ })).queryByRole("img", { name: "Online" }),
  ).toBeNull();
});

// fails if: an agent working shows in the typing line of people, or someone the Room does not know is named wrong
it("the typing line names the people typing, someone unknown as Someone, and never an agent", async () => {
  const source = await openRoom();

  act(() => source.emit("room.typing", { roomId: ROOM_ID, typing: [{ type: "agent", id: ATLAS }] }));
  expect(screen.queryByText("is typing…")).toBeNull();
  act(() =>
    source.emit("room.typing", {
      roomId: ROOM_ID,
      typing: [
        { type: "user", id: STRANGER },
        { type: "agent", id: ATLAS },
      ],
    }),
  );

  expect(screen.getByRole("status", { name: "Typing" })).toHaveTextContent("Someone is typing…");
});
