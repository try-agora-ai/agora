import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person adds themself to a Room, without an admin ("Join Room"): only an Owner, who already reads every
 * Room of the workspace (#21). The role is the one read under the workspace's lock, not the session's. Whether the
 * entry itself is allowed is still `canJoin`'s, as for anyone brought in.
 */
export function canJoinThemself(person: { workspaceRole: WorkspaceRole | null }): boolean {
  return person.workspaceRole === "owner";
}
