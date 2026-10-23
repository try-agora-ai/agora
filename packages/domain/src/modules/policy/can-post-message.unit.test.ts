import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canPostMessage } from "./can-post-message.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };

// fails if: someone who is not an active member posts in the Room, or an active member is refused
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
    name: "a person of the workspace who is not in the Room",
    actor: member,
    facts: { membership: null },
    expected: false,
  },
  {
    name: "a suspended member (#304)",
    actor: member,
    facts: { membership: { role: "member", status: "suspended" } },
    expected: false,
  },
  { name: "an Owner who is not in the Room", actor: owner, facts: { membership: null }, expected: false },
])("$name: $expected", ({ actor, facts, expected }) => {
  expect(canPostMessage(actor, facts)).toBe(expected);
});
