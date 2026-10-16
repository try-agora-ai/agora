import type { WorkspaceRole } from "../../platform/auth-context.ts";

/** A person of the workspace as the permission to create agents sees them. */
export type AgentCreatorFacts = { role: WorkspaceRole; canManageAgents: boolean };

/** An Owner always creates agents; a member only when an Owner allowed it (#10). */
export function canCreateAgents(person: AgentCreatorFacts): boolean {
  return person.role === "owner" || person.canManageAgents;
}
