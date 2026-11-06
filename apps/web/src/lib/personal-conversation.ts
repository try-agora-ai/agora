import type { RoomResponse } from "@agora/contracts";

/**
 * ADR-0086: what a Room's answer shows of a conversation: its owner alone, a plain member, with no agents and nothing to
 * change. A Room rarely reads so (its creator is an admin), and only this one asks `/conversations/:id`.
 */
export function mayBeConversation(room: RoomResponse, userId: string): boolean {
  return (
    room.members.length === 1 &&
    // Stryker disable next-line OptionalChaining: the length check guarantees member zero exists; TypeScript still requires the guard.
    room.members[0]?.userId === userId &&
    room.members[0].role === "member" &&
    room.agents.length === 0 &&
    !room.canRename &&
    !room.canManageMembers &&
    !room.archived
  );
}
