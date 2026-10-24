import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canChangeRoomPermissions, type RoomPermissionsDecision } from "./can-change-room-permissions.ts";

type Member = { userId: string; role: WorkspaceRole | null; grantedCollectionIds: string[] };

const member = (userId: string, grantedCollectionIds: string[]): Member => ({
  userId,
  role: "member",
  grantedCollectionIds,
});

// fails if: a Collection is added to a Room while an active member cannot read it, a member who can (by grant or as
// an Owner) is listed, or the refusal does not list every member who lacks it, in the order of the facts
it.each<{ name: string; added: string[]; members: Member[]; expected: RoomPermissionsDecision }>([
  {
    name: "every active member holds a grant",
    added: ["a"],
    members: [member("u1", ["a"]), member("u2", ["a", "b"])],
    expected: { allowed: true },
  },
  {
    name: "one member holds no grant",
    added: ["a"],
    members: [member("u1", ["a"]), member("u2", ["b"])],
    expected: { allowed: false, reason: "members_without_access", userIds: ["u2"] },
  },
  {
    name: "two members lack one of two Collections each",
    added: ["a", "b"],
    members: [member("u1", ["a"]), member("u2", ["a", "b"]), member("u3", ["b"])],
    expected: { allowed: false, reason: "members_without_access", userIds: ["u1", "u3"] },
  },
  {
    name: "an Owner without a grant",
    added: ["a"],
    members: [{ userId: "u1", role: "owner", grantedCollectionIds: [] }, member("u2", ["a"])],
    expected: { allowed: true },
  },
  {
    name: "a member no longer in the workspace",
    added: ["a"],
    members: [{ userId: "u1", role: null, grantedCollectionIds: ["a"] }],
    expected: { allowed: false, reason: "members_without_access", userIds: ["u1"] },
  },
  {
    name: "a Room without active members",
    added: ["a"],
    members: [],
    expected: { allowed: true },
  },
])("add Collections to the Room's permissions when $name", ({ added, members, expected }) => {
  expect(canChangeRoomPermissions({ addedCollectionIds: added }, { activeMembers: members })).toEqual(expected);
});

// fails if: some combination of roles and grants lets a change through that leaves an active member unable to read a
// Collection of the Room
it("after any change it allows, no active member lacks a Collection that was added", () => {
  const roles: Array<WorkspaceRole | null> = ["owner", "member", null];
  const grants = [[], ["a"], ["b"], ["a", "b"]];
  const people = roles.flatMap((role) => grants.map((granted) => ({ role, grantedCollectionIds: granted })));
  let allowed = 0;
  for (const first of people) {
    for (const second of people) {
      const members = [
        { userId: "u1", ...first },
        { userId: "u2", ...second },
      ];
      const decision = canChangeRoomPermissions({ addedCollectionIds: ["a", "b"] }, { activeMembers: members });
      const reads = (m: (typeof members)[number]) =>
        m.role === "owner" || (m.role === "member" && m.grantedCollectionIds.length === 2);
      const lacking = members.filter((m) => !reads(m)).map((m) => m.userId);
      expect(decision).toEqual(
        lacking.length === 0
          ? { allowed: true }
          : { allowed: false, reason: "members_without_access", userIds: lacking },
      );
      if (decision.allowed) allowed += 1;
    }
  }
  // In each of the two places, an Owner with any of the 4 sets of grants or a member with both: 5 × 5.
  expect(allowed).toBe(25);
});
