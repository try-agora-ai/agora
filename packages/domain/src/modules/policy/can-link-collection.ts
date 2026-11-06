import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canChangeRoomPermissions } from "./can-change-room-permissions.ts";
import { canManageRoomCollections } from "./can-manage-room-collections.ts";
import type { RoomMembershipFact } from "./can-read-room.ts";
import { canSeeCollection } from "./can-see-collection.ts";
import type { CollectionAccessFacts } from "./missing-collections.ts";

/**
 * Why linking was refused: not an admin of the Room, a Collection the person does not see (#248), or one an active
 * member of the Room does not read, with who (#301).
 */
export type LinkCollectionDecision =
  | { allowed: true }
  | { allowed: false; reason: "not_room_admin" | "collection_not_found" }
  | { allowed: false; reason: "members_without_access"; userIds: string[] };

/**
 * Whether the person links a Collection to the Room (#248): an active admin of the Room who sees the Collection, an
 * Owner through their role and a member through an active grant. Being an Owner puts no Collection in a Room the
 * Owner is not an admin of. A Collection the person does not see, or that does not exist (`null`), reads as one that
 * does not exist, before anything is said about the members. #301: the link widens the Room's permissions, so every
 * active member must read the Collection too (`canChangeRoomPermissions`).
 */
export function canLinkCollection(
  person: { role: WorkspaceRole; membership: RoomMembershipFact | null },
  collection: { id: string; hasActiveGrant: boolean; audience?: string } | null,
  room: { activeMembers: ReadonlyArray<CollectionAccessFacts & { userId: string }> },
): LinkCollectionDecision {
  if (!canManageRoomCollections(person)) return { allowed: false, reason: "not_room_admin" };
  if (collection === null || !canSeeCollection(person, collection)) {
    return { allowed: false, reason: "collection_not_found" };
  }
  return canChangeRoomPermissions({ addedCollectionIds: [collection.id] }, room);
}
