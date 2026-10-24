import { expect, it } from "vitest";
import { canJoin, type JoinDecision, type JoinPerson } from "./can-join.ts";

const room = { workspaceId: "w1" };

// fails if: a person of another workspace, or someone already in the Room, is let in; or a person of the
// workspace who is not in it yet is refused
it.each<{ name: string; person: JoinPerson; expected: JoinDecision }>([
  {
    name: "a person of the Room's workspace who is not in it",
    person: { workspaceId: "w1", membership: null },
    expected: { allowed: true },
  },
  {
    name: "a person of another workspace",
    person: { workspaceId: "w2", membership: null },
    expected: { allowed: false, reason: "not_in_workspace" },
  },
  {
    name: "a person who belongs to no workspace the caller sees",
    person: { workspaceId: null, membership: null },
    expected: { allowed: false, reason: "not_in_workspace" },
  },
  {
    name: "an active member",
    person: { workspaceId: "w1", membership: { role: "member", status: "active" } },
    expected: { allowed: false, reason: "already_a_member" },
  },
  {
    name: "an active admin",
    person: { workspaceId: "w1", membership: { role: "admin", status: "active" } },
    expected: { allowed: false, reason: "already_a_member" },
  },
  {
    name: "a suspended member (#304)",
    person: { workspaceId: "w1", membership: { role: "member", status: "suspended" } },
    expected: { allowed: false, reason: "already_a_member" },
  },
])("$name", ({ person, expected }) => {
  expect(canJoin(person, room)).toEqual(expected);
});
