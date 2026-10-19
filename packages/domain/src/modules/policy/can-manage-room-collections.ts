import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Whether the person manages the Collections of the Room (#248): any active admin of it is offered the Collections to
 * link and unlinks one. Linking a given Collection also asks to see it (`canLinkCollection`); unlinking does not, so
 * an admin whose grant was revoked still takes out of the Room a Collection that feeds its agent.
 */
export function canManageRoomCollections(facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active" && facts.membership.role === "admin";
}
