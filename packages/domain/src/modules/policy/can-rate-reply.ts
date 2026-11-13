import type { AuthContext } from "../../platform/auth-context.ts";
import { canSeeUsage } from "./can-manage-people.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Launch pack: who rates an agent's reply, privately: an active member of the Room. An Owner who only reads it does
 * not. Archiving does not stop a rating, which never writes to the Room; "Redo" posts and asks `canPostMessage`.
 */
export function canRateReply(_actor: AuthContext, facts: RoomAccessFacts & { archived: boolean }): boolean {
  return facts.membership?.status === "active";
}

/** Who sees the counts of an agent's ratings, across the workspace's Rooms: who sees Usage (ADR-0107). */
export function canSeeReplyRatings(actor: AuthContext): boolean {
  return canSeeUsage(actor);
}
