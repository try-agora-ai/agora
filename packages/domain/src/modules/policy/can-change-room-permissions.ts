import { type CollectionAccessFacts, missingCollections } from "./missing-collections.ts";

/** Whether the Room's permissions may grow, or who among its active members would not read what is added. */
export type RoomPermissionsDecision =
  | { allowed: true }
  | { allowed: false; reason: "members_without_access"; userIds: string[] };

/**
 * Whether Collections are added to the Room's permissions (#301): only when every active member reads each of them.
 * A suspended member does not count (#3, P1): `activeMembers` holds only the active ones. The refusal lists every
 * member who lacks one, in the order of the facts, so the admin sees who needs access.
 */
export function canChangeRoomPermissions(
  change: { addedCollectionIds: readonly string[] },
  room: { activeMembers: ReadonlyArray<CollectionAccessFacts & { userId: string }> },
): RoomPermissionsDecision {
  const userIds = room.activeMembers
    .filter((member) => missingCollections(member, change.addedCollectionIds).length > 0)
    .map((member) => member.userId);
  return userIds.length === 0 ? { allowed: true } : { allowed: false, reason: "members_without_access", userIds };
}
