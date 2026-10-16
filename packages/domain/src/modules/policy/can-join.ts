import type { RoomMembershipFact } from "./can-read-room.ts";

/** The person who would enter the Room: the workspace they were found in (`null` when not found) and their membership. */
export type JoinPerson = { workspaceId: string | null; membership: RoomMembershipFact | null };
export type JoinDecision = { allowed: true } | { allowed: false; reason: "not_in_workspace" | "already_a_member" };

/**
 * Whether a person may enter the Room, whoever brings them in. Every entry goes through here (#14): today it only
 * checks that the person is of the Room's workspace and not in it yet. The access to the Room's Collections, which
 * comes with the permissions epic, is added here and nowhere else.
 */
export function canJoin(person: JoinPerson, room: { workspaceId: string }): JoinDecision {
  if (person.workspaceId !== room.workspaceId) return { allowed: false, reason: "not_in_workspace" };
  if (person.membership !== null) return { allowed: false, reason: "already_a_member" };
  return { allowed: true };
}
