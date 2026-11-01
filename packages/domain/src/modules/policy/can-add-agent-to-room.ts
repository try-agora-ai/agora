import type { AuthContext } from "../../platform/auth-context.ts";
import { canChangeRoomPermissions } from "./can-change-room-permissions.ts";
import { canManageRoomAgents } from "./can-manage-room-agents.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";
import type { CollectionAccessFacts } from "./missing-collections.ts";

/** Why adding the agent was refused: not an active admin of the Room, or members who would not read what it brings. */
export type AddAgentDecision =
  | { allowed: true }
  | { allowed: false; reason: "not_room_admin" }
  | { allowed: false; reason: "members_without_access"; userIds: string[] };

/**
 * ADR-0082: whether the person adds the agent to the Room. An active admin of the Room (`canManageRoomAgents`), and the
 * Collections the agent knows that the Room does not have yet widen its permissions, so every active member must read
 * each of them (`canChangeRoomPermissions`): an agent never answers a member with what that member cannot read.
 */
export function canAddAgentToRoom(
  person: AuthContext,
  room: RoomAccessFacts,
  agent: { newCollectionIds: readonly string[] },
  members: { activeMembers: ReadonlyArray<CollectionAccessFacts & { userId: string }> },
): AddAgentDecision {
  if (!canManageRoomAgents(person, room)) return { allowed: false, reason: "not_room_admin" };
  return canChangeRoomPermissions({ addedCollectionIds: agent.newCollectionIds }, members);
}
