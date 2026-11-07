import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";

// ADR-0107: a Manager runs the people of the workspace without reading its Rooms. What only an Owner does (All rooms,
// the Access log, Runs, Security, assigning roles) stays in `canManageWorkspace`, `canSeeAllRooms` and `canSeeRuns`.
const ownerOrManager = (actor: { role: WorkspaceRole | null }) => actor.role === "owner" || actor.role === "manager";

/** Whether the person sees People and invites, resends and revokes invites: an Owner or a Manager (#952). */
export function canManagePeople(actor: AuthContext): boolean {
  return ownerOrManager(actor);
}

/**
 * Whether the person creates, renames and removes groups and changes who is in them: an Owner or a Manager (#952,
 * ADR-0105). Groups read the role from the database, `null` for a person who left the workspace.
 */
export function canManageGroups(actor: { role: WorkspaceRole | null }): boolean {
  return ownerOrManager(actor);
}

/** Whether the person sees Usage, in Manage: an Owner or a Manager (#952, Usage in #949). */
export function canSeeUsage(actor: AuthContext): boolean {
  return ownerOrManager(actor);
}

/**
 * Whether the person takes `target` out of the workspace: an Owner removes anyone, themself included; a Manager only a
 * member, never an Owner nor another Manager (#952). The workspace keeping an Owner is checked by the database.
 */
export function canRemoveFromWorkspace(actor: AuthContext, target: { role: WorkspaceRole }): boolean {
  if (actor.role === "owner") return true;
  return actor.role === "manager" && target.role === "member";
}
