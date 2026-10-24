import { expect, it } from "vitest";
import { canJoin, type JoinDecision, type JoinPerson } from "./can-join.ts";
import { missingCollections } from "./missing-collections.ts";

const room = { workspaceId: "w1", entryRequirement: [] };
const readsNothing = { role: "member", grantedCollectionIds: [] } as const;

// fails if: a person of another workspace, or someone already in the Room, is let in; or a person of the
// workspace who is not in it yet is refused
it.each<{ name: string; person: JoinPerson; expected: JoinDecision }>([
  {
    name: "a person of the Room's workspace who is not in it",
    person: { workspaceId: "w1", membership: null, access: readsNothing },
    expected: { allowed: true },
  },
  {
    name: "a person of another workspace",
    person: { workspaceId: "w2", membership: null, access: readsNothing },
    expected: { allowed: false, reason: "not_in_workspace" },
  },
  {
    name: "a person who belongs to no workspace the caller sees",
    person: { workspaceId: null, membership: null, access: { role: null, grantedCollectionIds: [] } },
    expected: { allowed: false, reason: "not_in_workspace" },
  },
  {
    name: "an active member",
    person: { workspaceId: "w1", membership: { status: "active" }, access: readsNothing },
    expected: { allowed: false, reason: "already_a_member" },
  },
  {
    name: "a suspended member",
    person: { workspaceId: "w1", membership: { status: "suspended" }, access: readsNothing },
    expected: { allowed: false, reason: "already_a_member" },
  },
])("$name", ({ person, expected }) => {
  expect(canJoin(person, room)).toEqual(expected);
});

const withCollections = { workspaceId: "w1", entryRequirement: ["c1", "c2"] };

// fails if: a person who lacks a Collection of the Room's entry requirement is let in, the refusal does not say which
// Collections they lack, an Owner without grants is refused, or one with every grant is refused (#303)
it.each<{ name: string; person: JoinPerson; expected: JoinDecision }>([
  {
    name: "a member with a grant to every Collection the Room requires",
    person: { workspaceId: "w1", membership: null, access: { role: "member", grantedCollectionIds: ["c2", "c1"] } },
    expected: { allowed: true },
  },
  {
    name: "a member without a grant to one of them",
    person: { workspaceId: "w1", membership: null, access: { role: "member", grantedCollectionIds: ["c1", "c9"] } },
    expected: { allowed: false, reason: "missing_access", collectionIds: ["c2"] },
  },
  {
    name: "a member without any grant",
    person: { workspaceId: "w1", membership: null, access: readsNothing },
    expected: { allowed: false, reason: "missing_access", collectionIds: ["c1", "c2"] },
  },
  {
    name: "an Owner without any grant, who reads every Collection by role",
    person: { workspaceId: "w1", membership: null, access: { role: "owner", grantedCollectionIds: [] } },
    expected: { allowed: true },
  },
  {
    name: "a member already in the Room, who lacks a Collection",
    person: { workspaceId: "w1", membership: { status: "active" }, access: readsNothing },
    expected: { allowed: false, reason: "already_a_member" },
  },
])("$name", ({ person, expected }) => {
  expect(canJoin(person, withCollections)).toEqual(expected);
});

// fails if: some combination of role and grants lets a person in who does not read the whole entry requirement
it("after an accepted entry, the person reads every Collection of the entry requirement", () => {
  const required = ["c1", "c2"];
  const grantSets = [[], ["c1"], ["c2"], ["c1", "c2"], ["c3"]];
  let accepted = 0;
  for (const role of ["owner", "member", null] as const) {
    for (const grantedCollectionIds of grantSets) {
      const access = { role, grantedCollectionIds };
      const decision = canJoin(
        { workspaceId: role === null ? null : "w1", membership: null, access },
        { workspaceId: "w1", entryRequirement: required },
      );
      if (!decision.allowed) continue;
      accepted += 1;
      expect(missingCollections(access, required)).toEqual([]);
    }
  }
  // The five Owners and the one member with both grants.
  expect(accepted).toBe(6);
});
