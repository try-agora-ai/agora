import { RoomEvent as RoomEventSchema } from "@agora/contracts";
import type { RoomEvent } from "@agora/domain";
import { expect, it } from "vitest";
import { toRoomEventDto } from "./rooms.dto.ts";

// #757 (ADR-0082): the domain names to each person only the Collections they read in an agent's suspension.

const stored: Extract<RoomEvent, { type: "agent.suspended" }> = {
  seq: 4,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  type: "agent.suspended",
  author: { type: "user", id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
  payload: {
    agentId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
    name: "Atlas",
    collections: [
      { collectionId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1", name: "Pricing" },
      { collectionId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2", name: "Roadmap" },
    ],
    userIds: ["0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2"],
  },
  createdAt: new Date("2026-11-01T10:00:00.000Z"),
};

// fails if: transporting a historical memory citation loses the question's date, axis or replacement time
it("preserves historical memory citation metadata in the public event", () => {
  const id = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
  const at = "2026-11-10T12:00:00.000Z";
  const event: RoomEvent = {
    seq: 5,
    eventId: id,
    type: "message.posted",
    author: { type: "agent", id },
    createdAt: new Date(at),
    payload: {
      text: "Then: Friday :cite[1]",
      replyToSeq: 1,
      citations: [
        {
          number: 1,
          sourceKind: "room_memory",
          kind: "decision",
          title: "Known on the requested date",
          snippet: "Friday",
          workspaceId: id,
          roomId: id,
          memoryId: id,
          versionId: id,
          recordedAt: at,
          validFrom: at,
          validTo: null,
          status: "active",
          confirmedBy: null,
          sources: [{ seq: 1, at }],
          asOf: at,
          asOfBasis: "recorded",
          supersededAt: "2026-11-12T12:00:00.000Z",
        },
      ],
    },
  };
  const dto = RoomEventSchema.parse(toRoomEventDto(event));
  expect(dto.type === "message.posted" && dto.payload.citations?.[0]).toMatchObject({
    asOf: at,
    asOfBasis: "recorded",
    supersededAt: "2026-11-12T12:00:00.000Z",
  });
});

// fails if: a suspension that did not go through the reader's reading names a Collection, or does not count them all
it("a suspension not read for a person names no Collection and counts them all", () => {
  const dto = toRoomEventDto(stored);

  expect(RoomEventSchema.parse(dto)).toEqual(dto);
  expect(dto.type === "agent.suspended" && [dto.payload.collections, dto.payload.hiddenCollectionCount]).toEqual([
    [],
    2,
  ]);
});

// fails if: a suspension read for a person loses the Collections they read, or their count of the others
it("a suspension read for a person names what they read and counts the rest", () => {
  const read = {
    ...stored,
    payload: { ...stored.payload, collections: stored.payload.collections.slice(0, 1), hiddenCollectionCount: 1 },
  };

  const dto = toRoomEventDto(read);

  expect(dto.type === "agent.suspended" && [dto.payload.collections, dto.payload.hiddenCollectionCount]).toEqual([
    [{ collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1", name: "Pricing" }],
    1,
  ]);
});

// fails if: a reaction loses its public author, target, nullable emoji or immutable event header
it.each(["👍", null] as const)("a person's reaction preserves the full DTO with emoji %s", (emoji) => {
  const event: RoomEvent = {
    seq: 12,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
    type: "reaction.changed",
    author: { type: "user", id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
    payload: { messageSeq: 7, emoji },
    createdAt: new Date("2026-11-01T10:00:00.000Z"),
  };
  expect(RoomEventSchema.parse(toRoomEventDto(event))).toEqual({
    seq: 12,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
    type: "reaction.changed",
    author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
    payload: { messageSeq: 7, emoji },
    createdAt: "2026-11-01T10:00:00.000Z",
  });
});

// fails if: agent identity is lost or a system-authored reaction crosses the public boundary
it.each([{ type: "agent", id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" }, { type: "system" }] as const)(
  "a reaction with author $type keeps its identity or is refused",
  (author) => {
    const event: RoomEvent = {
      seq: 12,
      eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
      type: "reaction.changed",
      author,
      payload: { messageSeq: 7, emoji: "👍" },
      createdAt: new Date("2026-11-01T10:00:00.000Z"),
    };
    if (author.type === "system") {
      expect(() => toRoomEventDto(event)).toThrowError("A reaction has a system author");
    } else {
      expect(RoomEventSchema.parse(toRoomEventDto(event))).toEqual({
        seq: 12,
        eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
        type: "reaction.changed",
        author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
        payload: { messageSeq: 7, emoji: "👍" },
        createdAt: "2026-11-01T10:00:00.000Z",
      });
    }
  },
);
