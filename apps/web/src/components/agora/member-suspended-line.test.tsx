import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #303: a person who entered the Room without reading one of its Collections is in it suspended, and the Room reads a
// line saying so, whoever wrote the event, a person or the system (#304). The panel and the screens are #310's.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const CAL = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
};

const suspended = (seq: number, author: { type: "user"; id: string } | { type: "system" }) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "member.suspended",
  author,
  payload: {
    userId: CAL,
    name: "Cal Rocha",
    collections: [
      { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Sales playbook" },
      { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Pricing" },
    ],
  },
  createdAt: "2026-10-02T10:00:00.000Z",
});

// fails if: a suspension breaks the conversation, shows no line, or the line leaves out the Collections
it("a member sees a line for a person suspended in the Room, naming the Collections they lack", async () => {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: { events: [suspended(1, { type: "user", id: CAL }), suspended(2, { type: "system" })], lastSeq: 2 },
    },
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
    />,
  );

  expect((await screen.findAllByRole("note")).map((note) => note.textContent)).toEqual([
    "Cal Rocha lost access to Sales playbook, Pricing and is suspended",
    "Cal Rocha lost access to Sales playbook, Pricing and is suspended",
  ]);
});
