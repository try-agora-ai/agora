import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canAppearInRoom } from "./can-appear-in-room.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };

// fails if: an Owner who only reads the Room shows in its presence or typing, or an active member does not (#21)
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
    expected: true,
  },
  {
    name: "an Owner who joined",
    actor: owner,
    facts: { membership: { role: "member", status: "active" } },
    expected: true,
  },
  {
    name: "a suspended member (#304)",
    actor: member,
    facts: { membership: { role: "member", status: "suspended" } },
    expected: false,
  },
  { name: "an Owner who only reads", actor: owner, facts: { membership: null }, expected: false },
  { name: "a person outside the Room", actor: member, facts: { membership: null }, expected: false },
])("$name: $expected", ({ actor, facts, expected }) => {
  expect(canAppearInRoom(actor, facts)).toBe(expected);
});
