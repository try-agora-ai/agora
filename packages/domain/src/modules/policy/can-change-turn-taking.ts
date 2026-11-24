import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomKind } from "./can-read-conversation.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * #1328 (ADR-0117): whether the person switches how the Room's agents take a turn uncalled (a natural conversation, or
 * only when called): an active admin of an active Room, as for its memory. A direct message or a personal chat has no
 * such switch.
 */
export function canChangeTurnTaking(
  _actor: AuthContext,
  facts: RoomAccessFacts & { archived: boolean; kind: RoomKind },
): boolean {
  return (
    facts.membership?.status === "active" &&
    facts.membership.role === "admin" &&
    !facts.archived &&
    facts.kind === "room"
  );
}
