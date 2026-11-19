import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomKind } from "./can-read-conversation.ts";
import { canReadRoom, type RoomAccessFacts, type RoomReadFacts } from "./can-read-room.ts";

/**
 * #988 (ADR-0110, D6): a Room's memory changes only while the Room is not archived and its memory is on. ADR-0110: a
 * personal conversation has no Room memory at all, whatever the web shows; ADR-0135: nor, for now, a direct message.
 */
type RoomMemoryFacts = RoomAccessFacts & { archived: boolean; memoryEnabled: boolean; kind: RoomKind };

/** ADR-0110: the memory has the Room's audience, the Owner's registered reading included; a conversation has none. */
export function canSeeRoomMemory(actor: AuthContext, facts: RoomReadFacts & { kind: RoomKind }): boolean {
  return facts.kind === "room" && canReadRoom(actor, facts);
}

/** ADR-0110 (D3): any active member confirms, and replaces; an agent never does. */
export function canConfirmMemory(_actor: AuthContext, facts: RoomMemoryFacts): boolean {
  return facts.membership?.status === "active" && !facts.archived && facts.memoryEnabled && facts.kind === "room";
}

/** ADR-0110 (D3): any active member forgets an item, visibly in the timeline. */
export function canRetractMemory(actor: AuthContext, facts: RoomMemoryFacts): boolean {
  return canConfirmMemory(actor, facts);
}

/** ADR-0110 (D3): Delete permanently, by an admin of the Room or by who confirmed the item, while an active member. */
export function canEraseMemory(actor: AuthContext, facts: RoomMemoryFacts & { confirmedBy: string | null }): boolean {
  if (!canConfirmMemory(actor, facts)) return false;
  return facts.membership?.role === "admin" || facts.confirmedBy === actor.userId;
}

/** ADR-0110 (D6): an active admin of the Room turns its memory on and off. */
export function canManageRoomMemory(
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

/** ADR-0116: the maintainer has one Room, never a human role or access to a personal conversation. */
export function canAdmitRoomMemory(
  actor: { type: "room_memory"; workspaceId: string; roomId: string },
  facts: { workspaceId: string; roomId: string; kind: RoomKind; archived: boolean; memoryEnabled: boolean },
): boolean {
  return (
    actor.type === "room_memory" &&
    actor.workspaceId === facts.workspaceId &&
    actor.roomId === facts.roomId &&
    facts.kind === "room" &&
    !facts.archived &&
    facts.memoryEnabled
  );
}

/** ADR-0112: Owner reading without participation never expands Metis memory. */
export function canRecallMyRoomMemory(_actor: AuthContext, facts: RoomReadFacts & { kind: RoomKind }): boolean {
  return facts.kind === "room" && facts.membership?.status === "active";
}
