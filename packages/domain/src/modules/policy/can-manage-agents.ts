import type { WorkspaceRole } from "../../platform/auth-context.ts";

/** A person of the workspace as the permission to manage agents sees them. */
export type AgentManagerFacts = { userId: string; role: WorkspaceRole; canManageAgents: boolean };

/**
 * The one rule of the catalog of agents (#16). Without `agent`, whether the person creates agents: an Owner always,
 * a member when an Owner allowed it (`can_manage_agents`, #10). With `agent`, whether they edit, archive and restore
 * it: an Owner any agent; a member only the ones they created, and only while still allowed. A published agent can
 * be added to other people's Rooms and spends on models, so it needs someone answerable for it.
 */
export function canManageAgents(
  person: AgentManagerFacts,
  agent?: { createdBy: string; origin?: string | null },
): boolean {
  if (agent?.origin === "agora") return false;
  if (person.role === "owner") return true;
  if (!person.canManageAgents) return false;
  return agent === undefined || agent.createdBy === person.userId;
}
