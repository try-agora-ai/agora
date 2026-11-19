import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const person = (n: number, name: string) => ({ id: `user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b${n}`, name });
const ADA = person(1, "Ada Lovelace");
const BEA = person(2, "Bea Souza");
const CY = person(3, "Cy Prado");
const DAN = person(4, "Dan Reis");
const EVE = person(5, "Eve Lima");
const FAY = person(6, "Fay Dias");
const ROOM = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [ADA, BEA, CY, DAN, EVE, FAY].map((p, i) => ({
    userId: p.id,
    name: p.name,
    role: i === 0 ? ("admin" as const) : ("member" as const),
  })),
};
const EVENTS = `/api/rooms/${ROOM.id}/events`;

async function renderRoom() {
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({
        fetch: fakeApiFetch({ [EVENTS]: { status: 200, body: { events: [], lastSeq: 0 } } }).fetch,
      })}
      realtime={live.realtime}
      room={roomAs(ROOM, ADA.id)}
      workspaceName="Acme"
      user={{ ...ADA, email: "ada@example.com", photoVersion: null }}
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

// #635: the faces are the button that opens Room settings; each face says who by its title.
const online = () => screen.queryByRole("button", { name: /^View members:/ });
const onlineNames = () => {
  const faces = online();
  return faces ? [...faces.querySelectorAll("[title]")].map((face) => face.getAttribute("title")) : [];
};

// fails if: the header leaves out who else has the Room open, shows the person themself, or grows past three faces
it("the header shows up to three other people present and how many more, never the person themself", async () => {
  const source = await renderRoom();
  expect(online()).toBeNull();

  act(() => source.emit("room.presence", { roomId: ROOM.id, present: [ADA.id, BEA.id, CY.id, DAN.id, EVE.id] }));

  expect(onlineNames()).toEqual(["Bea Souza", "Cy Prado", "Dan Reis", "1 more online"]);
  act(() => source.emit("room.presence", { roomId: ROOM.id, present: [ADA.id, CY.id] }));
  expect(onlineNames()).toEqual(["Cy Prado"]);
  act(() => source.emit("room.presence", { roomId: ROOM.id, present: [ADA.id] }));
  expect(online()).toBeNull();
});

// fails if: the Members panel does not mark who is present, the person included, or marks someone who is not
it("the Members panel marks each person present, the person themself included", async () => {
  const source = await renderRoom();
  fireEvent.click(screen.getByRole("button", { description: "Open Room details" }));
  const panel = screen.getByRole("complementary", { name: "Room details" });

  act(() => source.emit("room.presence", { roomId: ROOM.id, present: [ADA.id, CY.id] }));

  const marked = within(panel)
    .getAllByRole("listitem")
    .filter((row) => within(row).queryByRole("img", { name: "Online" }) !== null)
    .map((row) => row.getAttribute("aria-label"));
  expect(marked).toEqual(["Ada Lovelace (you)", "Cy Prado"]);
});
