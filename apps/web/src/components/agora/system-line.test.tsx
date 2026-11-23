import type { RoomEvent } from "@agora/contracts";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SystemLine } from "./system-line.tsx";

// #440: the line of an archive says how many unfinished runs and pending approvals it cancelled.

const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

const archived = (cancelled?: { runs: number; approvals: number }): Extract<RoomEvent, { type: "room.archived" }> => ({
  seq: 7,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  type: "room.archived",
  author: { type: "user", id: ADA },
  payload: cancelled === undefined ? {} : { cancelled },
  createdAt: "2026-10-31T10:00:00.000Z",
});

// fails if: the line of an archive does not say what it cancelled, in the singular or plural, or speaks of nothing
it.each([
  [undefined, "Ada Lovelace archived the Room"],
  [{ runs: 0, approvals: 0 }, "Ada Lovelace archived the Room"],
  [{ runs: 1, approvals: 0 }, "Ada Lovelace archived the Room · 1 run canceled"],
  [{ runs: 0, approvals: 2 }, "Ada Lovelace archived the Room · 2 approvals canceled"],
  [{ runs: 1, approvals: 1 }, "Ada Lovelace archived the Room · 1 run and 1 approval canceled"],
  [{ runs: 3, approvals: 2 }, "Ada Lovelace archived the Room · 3 runs and 2 approvals canceled"],
])("an archive that cancelled %o reads %s", (cancelled, line) => {
  render(<SystemLine event={archived(cancelled)} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  // The whole line, so a count of nothing ("· 0 runs canceled") is not taken for the line without one.
  expect(screen.getByRole("note").textContent).toBe(line);
});

// fails if: a restore reads as an archive, with or without a count
it("a restore reads as a restore", () => {
  const restored: Extract<RoomEvent, { type: "room.restored" }> = {
    ...archived(),
    seq: 8,
    type: "room.restored",
    payload: {},
  };

  render(<SystemLine event={restored} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  expect(screen.getByRole("note").textContent).toBe("Ada Lovelace restored the Room");
});

// fails if: an agent's suspension does not say what is lacking and by how many people, or its return reads otherwise
// (#757, ADR-0082)
// fails if: a Collection the reader does not read is named, or not counted
it.each([
  [["Pricing"], 0, 1, "Atlas is suspended: a member can't read Pricing"],
  [["Pricing", "Sales playbook"], 0, 2, "Atlas is suspended: 2 members can't read Pricing, Sales playbook"],
  [["Pricing"], 1, 1, "Atlas is suspended: a member can't read Pricing, 1 Collection more"],
  [["Pricing"], 2, 1, "Atlas is suspended: a member can't read Pricing, 2 Collections more"],
  [[], 1, 1, "Atlas is suspended: a member can't read 1 Collection"],
  [[], 3, 2, "Atlas is suspended: 2 members can't read 3 Collections"],
])("a suspension of an agent naming %o and hiding %d for %d people reads %s", (names, hidden, people, line) => {
  const event: Extract<RoomEvent, { type: "agent.suspended" }> = {
    seq: 9,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
    type: "agent.suspended",
    author: { type: "user", id: ADA },
    payload: {
      agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3",
      name: "Atlas",
      collections: names.map((name, index) => ({
        collectionId: `collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e${index}`,
        name,
      })),
      userIds: Array.from({ length: people }, (_, index) => `user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f${index}`),
      hiddenCollectionCount: hidden,
    },
    createdAt: "2026-11-01T10:00:00.000Z",
  };

  render(<SystemLine event={event} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  expect(screen.getByRole("note").textContent).toBe(line);
});

it("an agent's return reads as its return", () => {
  const event: Extract<RoomEvent, { type: "agent.reinstated" }> = {
    seq: 10,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d4",
    type: "agent.reinstated",
    author: { type: "user", id: ADA },
    payload: { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3", name: "Atlas" },
    createdAt: "2026-11-01T10:00:00.000Z",
  };

  render(<SystemLine event={event} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  expect(screen.getByRole("note").textContent).toBe("Atlas is back");
});

// fails if: a call inside the Room is said to be a Google Meet call, or an external meeting's start loses its platform
// (#1293)
it.each([
  ["livekit", "Ada Lovelace brought Atlas to a Room call"],
  ["google_meet", "Ada Lovelace brought Atlas to a Google Meet call"],
  ["zoom", "Ada Lovelace brought Atlas to a Zoom call"],
  ["teams", "Ada Lovelace brought Atlas to a Microsoft Teams call"],
] as const)("the start of a %s call reads %s", (platform, line) => {
  const event: Extract<RoomEvent, { type: "call.started" }> = {
    seq: 12,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d4",
    type: "call.started",
    author: { type: "user", id: ADA },
    payload: {
      callId: "call_0199e5c2-7f3a-7b4c-8d5e-000000000001",
      agentIds: ["agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3"],
      platform,
    },
    createdAt: "2026-10-31T10:00:00.000Z",
  };

  render(<SystemLine event={event} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  expect(screen.getByRole("note").textContent).toBe(line);
});

// fails if: the end of a call does not name the call it ends, or names one whose start is not known (#1293)
it.each([
  ["livekit", "user", "Ada Lovelace ended the Room call"],
  ["zoom", "system", "The Zoom call ended"],
  ["teams", "user", "Ada Lovelace ended the Microsoft Teams call"],
  [null, "system", "The call ended"],
  [null, "user", "Ada Lovelace ended the call"],
] as const)("the end of a %s call by the %s reads %s", (platform, by, line) => {
  const event: Extract<RoomEvent, { type: "call.ended" }> = {
    seq: 13,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d5",
    type: "call.ended",
    author: by === "user" ? { type: "user", id: ADA } : { type: "system" },
    payload: { callId: "call_0199e5c2-7f3a-7b4c-8d5e-000000000001" },
    createdAt: "2026-10-31T10:00:00.000Z",
  };

  render(<SystemLine event={event} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} callPlatform={platform} />);

  expect(screen.getByRole("note").textContent).toBe(line);
});
