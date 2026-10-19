import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person manages the Library (#245): browses the data sources of the workspace, creates, edits and removes
 * Collections and grants and revokes access to them. Only an Owner does (#2, "Decisões já tomadas"; DEC-061). The role
 * is the one read from the database, not the session's.
 */
export function canManageLibrary(person: { role: WorkspaceRole }): boolean {
  return person.role === "owner";
}
