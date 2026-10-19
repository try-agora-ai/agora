import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canLinkCollection, type LinkCollectionDecision } from "./can-link-collection.ts";
import type { RoomMembershipFact } from "./can-read-room.ts";

const admin: RoomMembershipFact = { role: "admin", status: "active" };
const member: RoomMembershipFact = { role: "member", status: "active" };

// fails if: someone other than an active admin of the Room links a Collection, or an admin links one they hold no
// grant to (an Owner sees every Collection, but still has to be an admin of the Room)
it.each<{
  name: string;
  role: WorkspaceRole;
  membership: RoomMembershipFact | null;
  hasActiveGrant: boolean;
  expected: LinkCollectionDecision;
}>([
  {
    name: "an admin with a grant",
    role: "member",
    membership: admin,
    hasActiveGrant: true,
    expected: { allowed: true },
  },
  {
    name: "an Owner who is an admin",
    role: "owner",
    membership: admin,
    hasActiveGrant: false,
    expected: { allowed: true },
  },
  {
    name: "an admin without a grant",
    role: "member",
    membership: admin,
    hasActiveGrant: false,
    expected: { allowed: false, reason: "collection_not_found" },
  },
  {
    name: "a member of the Room with a grant",
    role: "member",
    membership: member,
    hasActiveGrant: true,
    expected: { allowed: false, reason: "not_room_admin" },
  },
  {
    name: "an Owner who is a member of the Room",
    role: "owner",
    membership: member,
    hasActiveGrant: false,
    expected: { allowed: false, reason: "not_room_admin" },
  },
  {
    name: "an Owner outside the Room",
    role: "owner",
    membership: null,
    hasActiveGrant: false,
    expected: { allowed: false, reason: "not_room_admin" },
  },
])("link a Collection to the Room, $name", ({ role, membership, hasActiveGrant, expected }) => {
  expect(canLinkCollection({ role, membership }, { hasActiveGrant })).toEqual(expected);
});
