import type { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
import { agentsAfter, membersAfter } from "./room-members.ts";

const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const NOVA = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";

const agentEvent = (seq: number, type: "agent.added" | "agent.removed", agentId: string, name: string): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA },
  payload: { agentId, name },
  createdAt: "2026-10-16T00:00:00.000Z",
});

// fails if: an event older than the opening puts back the agent as it was then, over what the Room says now
it("an agent added, removed and added again keeps the name and the archive of the opening", () => {
  // Atlas was renamed to Atlas Prime and archived in Library after the last add; the Room is opened afterwards.
  const opened = [{ agentId: ATLAS, name: "Atlas Prime", archived: true }];
  const log = [
    agentEvent(1, "agent.added", ATLAS, "Atlas"),
    agentEvent(2, "agent.removed", ATLAS, "Atlas"),
    agentEvent(3, "agent.added", ATLAS, "Atlas"),
  ];

  expect(agentsAfter(opened, log)).toEqual([{ agentId: ATLAS, name: "Atlas Prime", archived: true }]);
});

// fails if: a removal or an add that happened after the opening does not change the list
it("an agent added or removed after the opening joins or leaves the list", () => {
  const opened = [{ agentId: ATLAS, name: "Atlas", archived: false }];
  const log = [agentEvent(4, "agent.removed", ATLAS, "Atlas"), agentEvent(5, "agent.added", NOVA, "Nova")];

  expect(agentsAfter(opened, log)).toEqual([{ agentId: NOVA, name: "Nova", archived: false }]);
});

// #757 (ADR-0082): an agent suspended in the Room, because a member does not read what it knows, and back.

const suspended = (seq: number, agentId: string, name: string): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  type: "agent.suspended",
  author: { type: "user", id: ADA },
  payload: { agentId, name, collections: [], userIds: [ADA], hiddenCollectionCount: 0 },
  createdAt: "2026-11-01T00:00:00.000Z",
});
const reinstated = (seq: number, agentId: string, name: string): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  type: "agent.reinstated",
  author: { type: "user", id: ADA },
  payload: { agentId, name },
  createdAt: "2026-11-01T00:00:00.000Z",
});

// fails if: a suspended agent can still be mentioned from the list, or does not come back to it, or a suspension
// changes the people of the Room
it("a suspended agent leaves the list of agents and comes back with its return; the people stay as they were", () => {
  const opened = [
    { agentId: ATLAS, name: "Atlas", archived: false },
    { agentId: NOVA, name: "Nova", archived: false },
  ];
  const people = [{ userId: ADA, name: "Ada", photoVersion: null, role: "admin" as const, status: "active" as const }];

  expect(agentsAfter(opened, [suspended(6, ATLAS, "Atlas")])).toEqual([
    { agentId: NOVA, name: "Nova", archived: false },
  ]);
  expect(agentsAfter(opened, [suspended(6, ATLAS, "Atlas"), reinstated(7, ATLAS, "Atlas")])).toEqual([
    { agentId: NOVA, name: "Nova", archived: false },
    { agentId: ATLAS, name: "Atlas", archived: false },
  ]);
  expect(membersAfter(people, [suspended(6, ATLAS, "Atlas"), reinstated(7, ATLAS, "Atlas")])).toEqual(people);
});

// fails if: an add or a return of an agent already in the list moves it or doubles it, or an agent's event changes
// the people of the Room
it("an add or a return of an agent already listed keeps the list as it was, and the people too", () => {
  const opened = [
    { agentId: ATLAS, name: "Atlas", archived: false },
    { agentId: NOVA, name: "Nova", archived: false },
  ];
  const people = [{ userId: ADA, name: "Ada", photoVersion: null, role: "admin" as const, status: "active" as const }];
  const log = [agentEvent(8, "agent.added", ATLAS, "Atlas"), reinstated(9, ATLAS, "Atlas")];

  expect(agentsAfter(opened, log)).toEqual(opened);
  const bea = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
  const joined: RoomEvent = {
    seq: 11,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000011",
    type: "member.added",
    author: { type: "user", id: ADA },
    payload: { userId: bea, name: "Bea" },
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  // Beside the agents' events, a person's still counts.
  expect(membersAfter(people, [...log, agentEvent(10, "agent.removed", NOVA, "Nova"), joined])).toEqual([
    ...people,
    { userId: bea, name: "Bea", photoVersion: null, role: "member", status: "active" },
  ]);
});

// fails if: reacting changes a member's role/status, adds a nameless member, or changes the agents list
it("a reaction changes neither the people nor the agents, before and after a person joins", () => {
  const people = [
    { userId: ADA, name: "Ada", photoVersion: null, role: "admin" as const, status: "suspended" as const },
  ];
  const agents = [{ agentId: ATLAS, name: "Atlas", archived: false }];
  const reaction: RoomEvent = {
    seq: 12,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000012",
    type: "reaction.changed",
    author: { type: "user", id: ADA },
    payload: { messageSeq: 1, emoji: "👍" },
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  const joined: RoomEvent = {
    seq: 13,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000013",
    type: "member.added",
    author: { type: "user", id: ADA },
    payload: { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2", name: "Bea" },
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  expect(membersAfter(people, [reaction])).toEqual([
    { userId: ADA, name: "Ada", photoVersion: null, role: "admin", status: "suspended" },
  ]);
  expect(
    membersAfter(people, [reaction, joined, { ...reaction, seq: 14, payload: { messageSeq: 1, emoji: null } }]),
  ).toEqual([
    { userId: ADA, name: "Ada", photoVersion: null, role: "admin", status: "suspended" },
    {
      userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2",
      name: "Bea",
      photoVersion: null,
      role: "member",
      status: "active",
    },
  ]);
  expect(agentsAfter(agents, [reaction])).toEqual([{ agentId: ATLAS, name: "Atlas", archived: false }]);
});

// fails if: a person the Room opened with, who leaves and comes back, loses the photo version the opening gave them
// (ADR-0137): the log's member.added carries no photo
it("a member who leaves and comes back keeps the photo version the Room opened with", () => {
  const bea = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
  const opened = [
    { userId: ADA, name: "Ada", photoVersion: null, role: "admin" as const, status: "active" as const },
    { userId: bea, name: "Bea", photoVersion: "7", role: "member" as const, status: "active" as const },
  ];
  const change = (seq: number, type: "member.removed" | "member.added"): RoomEvent => ({
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
    type,
    author: { type: "user", id: ADA },
    payload: { userId: bea, name: "Bea" },
    createdAt: "2026-11-01T00:00:00.000Z",
  });

  expect(membersAfter(opened, [change(20, "member.removed"), change(21, "member.added")])).toEqual(opened);
});
