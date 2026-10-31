import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person manages the Skills of the workspace (#644): creates one, edits it and archives and restores it.
 * Only an Owner does, as with the Tools and the Library (epic #643). Choosing a Skill for an agent is the agent's
 * editor's (`canManageAgents`). The role is the one read from the database, not the session's.
 */
export function canManageSkills(person: { role: WorkspaceRole }): boolean {
  return person.role === "owner";
}
