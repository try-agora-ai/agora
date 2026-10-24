import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canManageRoomAgents } from "./can-manage-room-agents.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const member: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };

// fails if: someone other than an active admin of the Room adds or removes its agents
it.each<{ name: string; actor: AuthContext; facts: RoomAccessFacts; expected: boolean }>([
  {
    name: "an active admin",
    actor: member,
    facts: { membership: { role: "admin", status: "active" } },
    expected: true,
  },
  {
    name: "an active member",
    actor: member,
    facts: { membership: { role: "member", status: "active" } },
    expected: false,
  },
  {
    name: "an Owner who is a member of the Room",
    actor: owner,
    facts: { membership: { role: "member", status: "active" } },
    expected: false,
  },
  {
    name: "a suspended admin (#304)",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" } },
    expected: false,
  },
  { name: "a person outside the Room", actor: member, facts: { membership: null }, expected: false },
  { name: "an Owner outside the Room", actor: owner, facts: { membership: null }, expected: false },
])("manage the Room's agents, $name: $expected", ({ actor, facts, expected }) => {
  expect(canManageRoomAgents(actor, facts)).toBe(expected);
});
