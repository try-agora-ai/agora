import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/** Whether the person adds people, promotes and demotes in the Room: only its active admins do (#14). */
export function canManageMembers(_actor: AuthContext, facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active" && facts.membership.role === "admin";
}

/**
 * Whether the person takes someone out of the Room: an admin removes anyone; any active member leaves by
 * removing themself. Whether the Room keeps an admin is checked apart, under the Room's lock.
 */
export function canRemoveMember(actor: AuthContext, facts: RoomAccessFacts, target: { userId: string }): boolean {
  if (facts.membership?.status !== "active") return false;
  return facts.membership.role === "admin" || target.userId === actor.userId;
}
