import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person manages the Tools of the workspace (#382): creates one, changes its audience, classifies its
 * operations, gives it a new token and retires it. Only an Owner does (P5, P7), as with the Library. The role is the
 * one read from the database, not the session's.
 */
export function canManageTools(person: { role: WorkspaceRole }): boolean {
  return person.role === "owner";
}
