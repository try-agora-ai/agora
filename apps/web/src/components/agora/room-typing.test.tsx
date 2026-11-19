import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const CARL_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ROOM = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA_ID, name: "Bea Souza", role: "member" as const },
    { userId: CARL_ID, name: "Carl Lima", role: "member" as const },
  ],
};
const EVENTS = `/api/rooms/${ROOM.id}/events`;
const MESSAGES = `POST /api/rooms/${ROOM.id}/messages`;
const EMPTY = { status: 200, body: { events: [], lastSeq: 0 } };

afterEach(() => {
  vi.useRealTimers();
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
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
  return live;
}

async function connected(live: ReturnType<typeof fakeRealtime>) {
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

const composer = () => screen.getByRole("textbox", { name: "Message" });
const type = (text: string) => fireEvent.change(composer(), { target: { value: text } });
const typingLine = () => screen.queryByRole("status", { name: "Typing" });

// fails if: the members do not see who is writing above the composer, the names are not put together, or the line
// stays after they stop
it("the line above the composer says who is typing, puts two names together and goes away when they stop", async () => {
  const live = renderRoom({ [EVENTS]: EMPTY });
  const source = await connected(live);
  expect(typingLine()).toBeNull();

  act(() => source.emit("room.typing", { roomId: ROOM.id, typing: [{ type: "user", id: BEA_ID }] }));
  expect(typingLine()).toHaveTextContent("Bea Souza is typing…");
  act(() =>
    source.emit("room.typing", {
      roomId: ROOM.id,
      typing: [
        { type: "user", id: BEA_ID },
        { type: "user", id: CARL_ID },
      ],
    }),
  );
  expect(typingLine()).toHaveTextContent("Bea Souza and Carl Lima are typing…");
  act(() => source.emit("room.typing", { roomId: ROOM.id, typing: [] }));

  expect(typingLine()).toBeNull();
});

// fails if: every keystroke goes to the server, a long pause is not signalled again, or emptying the composer and
// sending the message do not end the typing
it("writing tells the Room at most every 2 seconds, and emptying the composer or sending the message ends it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const live = renderRoom({
    [EVENTS]: EMPTY,
    [MESSAGES]: {
      status: 201,
      body: {
        seq: 1,
        eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
        type: "message.posted",
        author: { type: "user", id: ADA.id },
        payload: { text: "Hello" },
        createdAt: "2026-10-02T10:00:00.000Z",
      },
    },
  });
  await connected(live);

  type("H");
  type("He");
  type("Hel");
  vi.advanceTimersByTime(2_000);
  type("Hell");
  type("");
  type("Hello");
  fireEvent.keyDown(composer(), { key: "Enter" });

  expect(live.typing.map((signal) => signal.typing)).toEqual([true, true, false, true, false]);
  expect(new Set(live.typing.map((signal) => signal.roomId))).toEqual(new Set([ROOM.id]));
});
