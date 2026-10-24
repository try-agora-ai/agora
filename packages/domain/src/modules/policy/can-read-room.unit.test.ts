import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canReadRoom, type RoomReadFacts } from "./can-read-room.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };

// fails if: someone who is neither an active member nor an Owner reads the Room, an active member or an Owner is
// refused, or the role the session started with counts instead of the one read with the facts (#21)
it.each<{ name: string; actor: AuthContext; facts: RoomReadFacts; expected: boolean }>([
  {
    name: "an active admin",
    actor: member,
    facts: { membership: { role: "admin", status: "active" }, workspaceRole: "member" },
    expected: true,
  },
  {
    name: "an active member",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, workspaceRole: "member" },
    expected: true,
  },
  // #304: suspended for lacking access to a Collection the Room requires.
  {
    name: "a suspended admin",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" }, workspaceRole: null },
    expected: false,
  },
  {
    name: "a person of the workspace who is not in the Room",
    actor: member,
    facts: { membership: null, workspaceRole: "member" },
    expected: false,
  },
  {
    name: "an Owner who is not in the Room",
    actor: owner,
    facts: { membership: null, workspaceRole: "owner" },
    expected: true,
  },
  {
    name: "an Owner demoted since the session started, not in the Room",
    actor: owner,
    facts: { membership: null, workspaceRole: "member" },
    expected: false,
  },
  {
    name: "an Owner removed from the workspace since the session started",
    actor: owner,
    facts: { membership: null, workspaceRole: null },
    expected: false,
  },
])("$name: $expected", ({ actor, facts, expected }) => {
  expect(canReadRoom(actor, facts)).toBe(expected);
});
