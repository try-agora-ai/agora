import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// The Collections of a Room (#248): linking and unlinking one reads as a line in the conversation, for every member.

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza", email: "bea@example.com" };
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const COLLECTION_ID = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
};

const change = (seq: number, type: "collection.added" | "collection.removed") => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA.id },
  payload: { collectionId: COLLECTION_ID, name: "Sales playbook" },
  createdAt: "2026-10-02T10:00:00.000Z",
});

// fails if: a Collection linked to the Room or unlinked from it breaks the conversation or shows no line of it
it("a member sees a line for each Collection an admin linked to the Room or unlinked from it", async () => {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: { events: [change(1, "collection.added"), change(2, "collection.removed")], lastSeq: 2 },
    },
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={ROOM}
      workspaceName="Acme"
      user={BEA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
    />,
  );

  expect((await screen.findAllByRole("note")).map((note) => note.textContent)).toEqual([
    "Ada Lovelace added the Collection Sales playbook",
    "Ada Lovelace removed the Collection Sales playbook",
  ]);
});
