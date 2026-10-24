import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Whether the person asks the Owners for someone's access to the Collections the Room requires (#303, P6): only an
 * active admin of the Room, who is the one adding people to it. An Owner outside the Room grants the access instead.
 */
export function canRequestAccess(facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active" && facts.membership.role === "admin";
}
