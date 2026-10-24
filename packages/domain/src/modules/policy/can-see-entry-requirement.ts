import type { AuthContext } from "../../platform/auth-context.ts";
import { canReadRoom, type RoomReadFacts } from "./can-read-room.ts";

/**
 * Whether the person learns the entry requirement of the Room for `userId`, the Collections it asks and those that
 * person lacks (#301): an active admin of the Room, for anyone, and someone who reads the Room, for themself. A person
 * who does not read the Room learns nothing of it, not even about themself, so it does not reveal that it exists.
 */
export function canSeeEntryRequirement(actor: AuthContext, facts: RoomReadFacts, userId: string): boolean {
  if (facts.membership?.status === "active" && facts.membership.role === "admin") return true;
  return userId === actor.userId && canReadRoom(actor, facts);
}
