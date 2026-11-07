import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * Whether the person sees "All rooms" and its "Access log", in Manage: only an Owner does (#21), not a Manager
 * (#952, ADR-0107). Not even an admin of a Room sees which Owner opened what.
 */
export function canSeeAllRooms(actor: AuthContext): boolean {
  return actor.role === "owner";
}
