import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { countRenders } from "@/testing/render-count.ts";
import { RoomView } from "./room-view.tsx";

// #467: what does not change the conversation does not render it again: someone typing, the same people present; a
// new message renders itself alone.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA, name: "Bea Souza", role: "member" as const },
  ],
};
const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: seq % 2 === 0 ? ADA.id : BEA },
  payload: { text: `Message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const HISTORY = Array.from({ length: 50 }, (_, index) => message(index + 1));

/** The Room open with 50 messages, its stream ready. */
async function openRoom() {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: HISTORY, lastSeq: 50 } },
    [`/api/rooms/${ROOM_ID}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_ID}/collections`]: { status: 200, body: { collections: [] } },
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
  expect(await screen.findByText("Message 50")).toBeVisible();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

/** What `change` rendered, after the renders it caused settle. */
async function rendersOf(change: () => void) {
  const counter = countRenders();
  act(change);
  await act(async () => undefined);
  return counter.stop();
}

// fails if: someone typing renders the messages again
it("someone typing renders none of the messages", async () => {
  const source = await openRoom();

  const counted = await rendersOf(() =>
    source.emit("room.typing", { roomId: ROOM_ID, typing: [{ type: "user", id: BEA }] }),
  );

  expect(await screen.findByText("is typing…")).toBeVisible();
  expect(counted.renders.MessageBubble ?? 0).toBe(0);
  // A person typing reaches the composer alone: the conversation is not drawn at all.
  expect(counted.renders.RoomConversation ?? 0).toBe(0);
});

// fails if: the same people present again cause a commit at all
it("the same people present again cause no commit", async () => {
  const source = await openRoom();
  act(() => source.emit("room.presence", { roomId: ROOM_ID, present: [BEA] }));
  await act(async () => undefined);
  expect(screen.getByRole("button", { name: /^View members:/ })).toHaveAccessibleName(/Bea Souza/);

  const counted = await rendersOf(() => source.emit("room.presence", { roomId: ROOM_ID, present: [BEA] }));

  expect(counted.commits).toBe(0);
});

// fails if: a new message renders the messages already there again
it("a new message renders itself alone", async () => {
  const source = await openRoom();

  const counted = await rendersOf(() => source.emit("room.event", { roomId: ROOM_ID, event: message(51) }, "51"));

  expect(await screen.findByText("Message 51")).toBeVisible();
  expect(counted.renders.MessageBubble).toBe(1);
});
