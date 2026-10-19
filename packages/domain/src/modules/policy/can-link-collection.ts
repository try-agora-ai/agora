import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canManageRoomCollections } from "./can-manage-room-collections.ts";
import type { RoomMembershipFact } from "./can-read-room.ts";
import { canSeeCollection } from "./can-see-collection.ts";

/** Why linking was refused: not an admin of the Room, or a Collection the person does not see (#248). */
export type LinkCollectionDecision =
  | { allowed: true }
  | { allowed: false; reason: "not_room_admin" | "collection_not_found" };

/**
 * Whether the person links a Collection to the Room (#248): an active admin of the Room who sees the Collection, an
 * Owner through their role and a member through an active grant. Being an Owner puts no Collection in a Room the
 * Owner is not an admin of. A Collection the person does not see reads as one that does not exist.
 */
export function canLinkCollection(
  person: { role: WorkspaceRole; membership: RoomMembershipFact | null },
  collection: { hasActiveGrant: boolean },
): LinkCollectionDecision {
  if (!canManageRoomCollections(person)) return { allowed: false, reason: "not_room_admin" };
  if (!canSeeCollection(person, collection)) return { allowed: false, reason: "collection_not_found" };
  return { allowed: true };
}
