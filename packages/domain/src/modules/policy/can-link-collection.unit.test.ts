import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canLinkCollection, type LinkCollectionDecision } from "./can-link-collection.ts";
import type { RoomMembershipFact } from "./can-read-room.ts";
import type { CollectionAccessFacts } from "./missing-collections.ts";

const admin: RoomMembershipFact = { role: "admin", status: "active" };
const member: RoomMembershipFact = { role: "member", status: "active" };

type ActiveMember = CollectionAccessFacts & { userId: string };
const withGrant: ActiveMember = { userId: "u1", role: "member", grantedCollectionIds: ["c1"] };
const withoutGrant: ActiveMember = { userId: "u2", role: "member", grantedCollectionIds: [] };

// fails if: someone other than an active admin of the Room links a Collection, an admin links one they hold no grant
// to (an Owner sees every Collection, but still has to be an admin of the Room), one that does not exist, or one an
// active member of the Room does not read; or if a refusal for the members tells about a Collection the person does
// not see
it.each<{
  name: string;
  role: WorkspaceRole;
  membership: RoomMembershipFact | null;
  collection: { id: string; hasActiveGrant: boolean } | null;
  activeMembers?: ActiveMember[];
  expected: LinkCollectionDecision;
}>([
  {
    name: "an admin with a grant",
    role: "member",
    membership: admin,
    collection: { id: "c1", hasActiveGrant: true },
    activeMembers: [withGrant],
    expected: { allowed: true },
  },
  {
    name: "an Owner who is an admin",
    role: "owner",
    membership: admin,
    collection: { id: "c1", hasActiveGrant: false },
    expected: { allowed: true },
  },
  {
    name: "an admin without a grant",
    role: "member",
    membership: admin,
    collection: { id: "c1", hasActiveGrant: false },
    activeMembers: [withoutGrant],
    expected: { allowed: false, reason: "collection_not_found" },
  },
  {
    name: "an Owner who is an admin, for a Collection that does not exist",
    role: "owner",
    membership: admin,
    collection: null,
    activeMembers: [withoutGrant],
    expected: { allowed: false, reason: "collection_not_found" },
  },
  {
    name: "an admin with a grant, in a Room with a member without one",
    role: "member",
    membership: admin,
    collection: { id: "c1", hasActiveGrant: true },
    activeMembers: [withGrant, withoutGrant],
    expected: { allowed: false, reason: "members_without_access", userIds: ["u2"] },
  },
  {
    name: "a member of the Room with a grant",
    role: "member",
    membership: member,
    collection: { id: "c1", hasActiveGrant: true },
    activeMembers: [withoutGrant],
    expected: { allowed: false, reason: "not_room_admin" },
  },
  {
    name: "an Owner who is a member of the Room",
    role: "owner",
    membership: member,
    collection: { id: "c1", hasActiveGrant: false },
    expected: { allowed: false, reason: "not_room_admin" },
  },
  {
    name: "an Owner outside the Room",
    role: "owner",
    membership: null,
    collection: { id: "c1", hasActiveGrant: false },
    expected: { allowed: false, reason: "not_room_admin" },
  },
])("link a Collection to the Room, $name", ({ role, membership, collection, activeMembers = [], expected }) => {
  expect(canLinkCollection({ role, membership }, collection, { activeMembers })).toEqual(expected);
});
