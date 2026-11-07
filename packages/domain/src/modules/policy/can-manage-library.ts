import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * ADR-0101: workspace-wide Library management: sources, uploads to the Library, Collection creation, removal and
 * content selection. Only an Owner does; name, description, access and files sent to one Collection (#911) can be
 * delegated by canMaintainCollection. The role
 * is the one read from the database, not the session's.
 */
export function canManageLibrary(person: { role: WorkspaceRole }): boolean {
  return person.role === "owner";
}
