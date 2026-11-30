import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomKind } from "./can-read-conversation.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * #1411 (ADR-0171): whether the person switches "Welcome new members" of a team Room: an active admin of an active
 * team Room, as for how its agents take a turn. Any other Room has no welcome to switch.
 */
export function canChangeRoomWelcome(
  _actor: AuthContext,
  facts: RoomAccessFacts & { archived: boolean; kind: RoomKind; teamRoom: boolean },
): boolean {
  return (
    facts.membership?.status === "active" &&
    facts.membership.role === "admin" &&
    !facts.archived &&
    facts.kind === "room" &&
    facts.teamRoom
  );
}
