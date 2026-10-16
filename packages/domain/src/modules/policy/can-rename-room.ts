import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Whether the person renames the Room, the default Room included: only its active admins do (#115). Being Owner of
 * the workspace does not count, as for reading it.
 */
export function canRenameRoom(_actor: AuthContext, facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active" && facts.membership.role === "admin";
}
