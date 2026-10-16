import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Whether the person shows in the Room: in its presence, in "typing" and among whom a mention can name. Only an active
 * member does. An Owner who only reads the Room does not count as a member of it until they join (#21).
 */
export function canAppearInRoom(_actor: AuthContext, facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active";
}
