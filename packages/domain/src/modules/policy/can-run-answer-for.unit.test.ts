import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomReadFacts } from "./can-read-room.ts";
import { canAgentAnswer, canRunAnswerFor } from "./can-run-answer-for.ts";

const requester: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };

// fails if: the run of someone suspended while it generated stops (#3, E6), or the run of someone removed from the
// Room, or who left the workspace, goes on answering
it.each<{ name: string; facts: RoomReadFacts; expected: boolean }>([
  {
    name: "an active member",
    facts: { membership: { role: "member", status: "active" }, workspaceRole: null },
    expected: true,
  },
  {
    name: "a suspended member",
    facts: { membership: { role: "member", status: "suspended" }, workspaceRole: null },
    expected: true,
  },
  {
    name: "a suspended admin",
    facts: { membership: { role: "admin", status: "suspended" }, workspaceRole: null },
    expected: true,
  },
  {
    name: "an Owner who reads without being a member",
    facts: { membership: null, workspaceRole: "owner" },
    expected: true,
  },
  { name: "a person removed from the Room", facts: { membership: null, workspaceRole: "member" }, expected: false },
  { name: "a person who left the workspace", facts: { membership: null, workspaceRole: null }, expected: false },
])("$name: $expected", ({ facts, expected }) => {
  expect(canRunAnswerFor(requester, facts)).toBe(expected);
});

// fails if: Metis answers a shared Room or catalog agents enter personal conversations
it.each([
  { personal: true, origin: "agora", inRoom: false, allowed: true },
  { personal: true, origin: "workspace", inRoom: true, allowed: false },
  { personal: false, origin: "agora", inRoom: true, allowed: false },
  { personal: false, origin: "workspace", inRoom: true, allowed: true },
  { personal: false, origin: "workspace", inRoom: false, allowed: false },
  { personal: true, origin: "unknown", inRoom: true, allowed: false },
])("agent of origin $origin in personal=$personal: $allowed", ({ allowed, ...facts }) => {
  expect(canAgentAnswer(requester, facts)).toBe(allowed);
});
