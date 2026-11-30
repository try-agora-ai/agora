import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canChangeRoomWelcome } from "./can-change-room-welcome.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const member: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const admin: RoomAccessFacts = { membership: { role: "admin", status: "active" } };
const teamRoom = { archived: false, kind: "room" as const, teamRoom: true };

// fails if: someone other than an active admin of an active team Room switches its welcome (#1411)
it.each<{ name: string; actor: AuthContext; facts: Parameters<typeof canChangeRoomWelcome>[1]; expected: boolean }>([
  { name: "an active admin of a team Room", actor: member, facts: { ...admin, ...teamRoom }, expected: true },
  {
    name: "an active member",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, ...teamRoom },
    expected: false,
  },
  { name: "an Owner outside the Room", actor: owner, facts: { membership: null, ...teamRoom }, expected: false },
  {
    name: "a suspended admin",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" }, ...teamRoom },
    expected: false,
  },
  {
    name: "an admin of an archived Room",
    actor: member,
    facts: { ...admin, ...teamRoom, archived: true },
    expected: false,
  },
  {
    name: "an admin of a Room of no team",
    actor: member,
    facts: { ...admin, ...teamRoom, teamRoom: false },
    expected: false,
  },
  {
    name: "an admin of a direct message",
    actor: member,
    facts: { ...admin, ...teamRoom, kind: "direct" },
    expected: false,
  },
])("room welcome, $name: $expected", ({ actor, facts, expected }) => {
  expect(canChangeRoomWelcome(actor, facts)).toBe(expected);
});
