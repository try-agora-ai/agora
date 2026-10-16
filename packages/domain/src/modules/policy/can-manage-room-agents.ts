import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Whether the person adds agents of the catalog to the Room and removes them (#17): only its active admins. Being in
 * the catalog, or being an Owner of the workspace, puts no agent in any Room.
 */
export function canManageRoomAgents(_actor: AuthContext, facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active" && facts.membership.role === "admin";
}
