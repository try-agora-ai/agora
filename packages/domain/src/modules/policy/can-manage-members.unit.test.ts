import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canManageMembers, canRemoveMember } from "./can-manage-members.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const actor: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const admin: RoomAccessFacts = { membership: { role: "admin", status: "active" } };
const member: RoomAccessFacts = { membership: { role: "member", status: "active" } };
const outside: RoomAccessFacts = { membership: null };

// fails if: someone other than an active admin of the Room adds, promotes or demotes
it.each<{ name: string; actor: AuthContext; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active admin", actor, facts: admin, expected: true },
  { name: "an active member", actor, facts: member, expected: false },
  {
    name: "a suspended admin (#304)",
    actor,
    facts: { membership: { role: "admin", status: "suspended" } },
    expected: false,
  },
  { name: "a person outside the Room", actor, facts: outside, expected: false },
  { name: "an Owner outside the Room", actor: owner, facts: outside, expected: false },
])("manage members, $name: $expected", ({ actor, facts, expected }) => {
  expect(canManageMembers(actor, facts)).toBe(expected);
});

// fails if: a member removes someone else, or a person outside the Room removes anyone
it.each<{ name: string; facts: RoomAccessFacts; target: string; expected: boolean }>([
  { name: "an admin removes another person", facts: admin, target: "u2", expected: true },
  { name: "an admin leaves", facts: admin, target: "u1", expected: true },
  { name: "a member leaves", facts: member, target: "u1", expected: true },
  { name: "a member removes another person", facts: member, target: "u2", expected: false },
  { name: "a person outside the Room removes themself", facts: outside, target: "u1", expected: false },
  { name: "a person outside the Room removes another", facts: outside, target: "u2", expected: false },
])("remove, $name: $expected", ({ facts, target, expected }) => {
  expect(canRemoveMember(actor, facts, { userId: target })).toBe(expected);
});
