import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// The Collections of a Room (#248): a change of them reads as a line in the conversation, for every member, except the
// retirement of the admins' old links when the knowledge moved to the agents (#758), which reads as nothing.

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

const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";

const event = (seq: number, type: string, payload: Record<string, unknown>) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA.id },
  payload,
  createdAt: "2026-10-02T10:00:00.000Z",
});
const change = (seq: number, type: "collection.added" | "collection.removed", agentId?: string) =>
  event(seq, type, { collectionId: COLLECTION_ID, name: "Sales playbook", ...(agentId && { agentId }) });

function renderRoom(events: unknown[]) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events, lastSeq: events.length } },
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
}

// fails if: a Collection linked to the Room or unlinked from it breaks the conversation or shows no line of it
it("a member sees a line for each Collection an admin linked to the Room or unlinked from it", async () => {
  renderRoom([change(1, "collection.added"), change(2, "collection.removed")]);

  expect((await screen.findAllByRole("note")).map((note) => note.textContent)).toEqual([
    "Ada Lovelace added the Collection Sales playbook",
    "Ada Lovelace removed the Collection Sales playbook",
  ]);
});

// fails if: a Collection an agent brought in, or took out with it, reads as the admin's own link, or names no agent
// (#756, ADR-0082)
it("an agent added to the Room reads as bringing its Collections, and taken out as taking them out", async () => {
  const agentChange = (seq: number, type: "agent.added" | "agent.removed") =>
    event(seq, type, { agentId: ATLAS, name: "Atlas" });
  renderRoom([
    agentChange(1, "agent.added"),
    change(2, "collection.added", ATLAS),
    agentChange(3, "agent.removed"),
    change(4, "collection.removed", ATLAS),
  ]);

  expect((await screen.findAllByRole("note")).map((note) => note.textContent)).toEqual([
    "Ada Lovelace added Atlas",
    "Atlas brought Sales playbook",
    "Ada Lovelace removed Atlas",
    "Atlas took Sales playbook out",
  ]);
});

// fails if: the retirement of an admin's old link shows in the conversation (the founder's decision of 2026-10-31: no
// notice), or hiding it hides an ordinary removal or an addition next to it
it("the retirement of an admin's old link shows no line, and the lines around it stay", async () => {
  const retired = {
    ...event(2, "collection.removed", {
      collectionId: COLLECTION_ID,
      name: "Sales playbook",
      permissionsVersion: 2,
      reason: "knowledge_moved_to_agents",
    }),
    author: { type: "system" },
  };
  renderRoom([
    change(1, "collection.added"),
    retired,
    event(3, "agent.added", { agentId: ATLAS, name: "Atlas" }),
    change(4, "collection.added", ATLAS),
    change(5, "collection.removed"),
  ]);

  expect((await screen.findAllByRole("note")).map((note) => note.textContent)).toEqual([
    "Ada Lovelace added the Collection Sales playbook",
    "Ada Lovelace added Atlas",
    "Atlas brought Sales playbook",
    "Ada Lovelace removed the Collection Sales playbook",
  ]);
});

// fails if: the retirement, alone on a day, leaves the conversation a day's separator with nothing under it
it("the retirement alone on a day leaves no day separator", async () => {
  const yesterday = { ...change(1, "collection.added"), createdAt: "2026-10-01T10:00:00.000Z" };
  const retired = {
    ...event(2, "collection.removed", {
      collectionId: COLLECTION_ID,
      name: "Sales playbook",
      permissionsVersion: 2,
      reason: "knowledge_moved_to_agents",
    }),
    author: { type: "system" },
    createdAt: "2026-10-02T10:00:00.000Z",
  };
  renderRoom([yesterday, retired]);

  expect((await screen.findAllByRole("note")).map((note) => note.textContent)).toEqual([
    "Ada Lovelace added the Collection Sales playbook",
  ]);
  // One day, the one of the addition: the retirement's day has nothing to show.
  expect(screen.getAllByRole("separator")).toHaveLength(1);
});
