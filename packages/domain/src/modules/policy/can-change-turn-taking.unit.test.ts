import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canChangeTurnTaking } from "./can-change-turn-taking.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const member: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const admin: RoomAccessFacts = { membership: { role: "admin", status: "active" } };
const room = { archived: false, kind: "room" as const };

// fails if: someone other than an active admin of an active Room switches how its agents take a turn (#1328)
it.each<{ name: string; actor: AuthContext; facts: Parameters<typeof canChangeTurnTaking>[1]; expected: boolean }>([
  { name: "an active admin", actor: member, facts: { ...admin, ...room }, expected: true },
  {
    name: "an active member",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, ...room },
    expected: false,
  },
  { name: "an Owner outside the Room", actor: owner, facts: { membership: null, ...room }, expected: false },
  {
    name: "a suspended admin",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" }, ...room },
    expected: false,
  },
  {
    name: "an admin of an archived Room",
    actor: member,
    facts: { ...admin, ...room, archived: true },
    expected: false,
  },
  {
    name: "an admin of a direct message",
    actor: member,
    facts: { ...admin, ...room, kind: "direct" },
    expected: false,
  },
  {
    name: "the owner of a personal chat",
    actor: member,
    facts: { ...admin, ...room, kind: "personal" },
    expected: false,
  },
])("turn-taking, $name: $expected", ({ actor, facts, expected }) => {
  expect(canChangeTurnTaking(actor, facts)).toBe(expected);
});
