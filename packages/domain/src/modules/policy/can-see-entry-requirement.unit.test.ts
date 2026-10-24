import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomReadFacts } from "./can-read-room.ts";
import { canSeeEntryRequirement } from "./can-see-entry-requirement.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };

// fails if: someone other than an active admin of the Room learns another person's entry requirement, or a person
// learns their own for a Room they do not read, or an admin or a reader asking about themself is refused
it.each<{ name: string; actor: AuthContext; facts: RoomReadFacts; userId: string; expected: boolean }>([
  {
    name: "an active admin, about another person",
    actor: member,
    facts: { membership: { role: "admin", status: "active" }, workspaceRole: null },
    userId: "u3",
    expected: true,
  },
  {
    name: "an active member, about themself",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, workspaceRole: null },
    userId: "u2",
    expected: true,
  },
  {
    name: "an active member, about another person",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, workspaceRole: null },
    userId: "u3",
    expected: false,
  },
  {
    name: "a suspended admin, about another person (#304)",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" }, workspaceRole: null },
    userId: "u9",
    expected: false,
  },
  {
    name: "a suspended member, about themself (#304)",
    actor: member,
    facts: { membership: { role: "member", status: "suspended" }, workspaceRole: null },
    userId: "u2",
    expected: false,
  },
  {
    name: "an Owner outside the Room, about themself",
    actor: owner,
    facts: { membership: null, workspaceRole: "owner" },
    userId: "u1",
    expected: true,
  },
  {
    name: "an Owner outside the Room, about another person",
    actor: owner,
    facts: { membership: null, workspaceRole: "owner" },
    userId: "u3",
    expected: false,
  },
  {
    name: "a person of the workspace outside the Room, about themself",
    actor: member,
    facts: { membership: null, workspaceRole: "member" },
    userId: "u2",
    expected: false,
  },
  {
    name: "a person of the workspace outside the Room, about another person",
    actor: member,
    facts: { membership: null, workspaceRole: "member" },
    userId: "u3",
    expected: false,
  },
])("see the entry requirement, $name: $expected", ({ actor, facts, userId, expected }) => {
  expect(canSeeEntryRequirement(actor, facts, userId)).toBe(expected);
});
