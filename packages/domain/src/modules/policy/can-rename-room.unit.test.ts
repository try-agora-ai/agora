import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { canRenameRoom } from "./can-rename-room.ts";

const member: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const admin: RoomAccessFacts = { membership: { role: "admin", status: "active" } };
const roomMember: RoomAccessFacts = { membership: { role: "member", status: "active" } };
const outside: RoomAccessFacts = { membership: null };

// fails if: someone other than an active admin of the Room renames it (#115)
it.each<{ name: string; actor: AuthContext; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active admin", actor: member, facts: admin, expected: true },
  { name: "an Owner who is an admin of the Room", actor: owner, facts: admin, expected: true },
  { name: "an active member", actor: member, facts: roomMember, expected: false },
  { name: "an Owner who is a member of the Room", actor: owner, facts: roomMember, expected: false },
  {
    name: "a suspended admin (#304)",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" } },
    expected: false,
  },
  { name: "a person outside the Room", actor: member, facts: outside, expected: false },
  { name: "an Owner outside the Room", actor: owner, facts: outside, expected: false },
])("rename, $name: $expected", ({ actor, facts, expected }) => {
  expect(canRenameRoom(actor, facts)).toBe(expected);
});
