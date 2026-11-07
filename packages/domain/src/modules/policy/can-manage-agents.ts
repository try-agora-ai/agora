import type { WorkspaceRole } from "../../platform/auth-context.ts";

/** Governance → "Who can create agents" (#948): `everyone`, or `owners` and the members an Owner allowed. */
export type AgentCreation = "everyone" | "owners";

/** A person of the workspace as the permission to manage agents sees them. */
export type AgentManagerFacts = {
  userId: string;
  role: WorkspaceRole;
  canManageAgents: boolean;
  agentCreation: AgentCreation;
};

/**
 * The one rule of the catalog of agents (#16). Without `agent`, whether the person creates agents: an Owner always;
 * a member when the workspace lets everyone create them (#948) or, with Owners only, when an Owner allowed it
 * (`can_manage_agents`, #10). With `agent`, whether they edit, archive and restore it: an Owner any agent; a member
 * only the ones they created, and only while they still could create one. A published agent can be added to other
 * people's Rooms and spends on models, so it needs someone answerable for it.
 */
export function canManageAgents(
  person: AgentManagerFacts,
  agent?: { createdBy: string; origin?: string | null },
): boolean {
  if (agent?.origin === "agora") return false;
  if (person.role === "owner") return true;
  if (person.agentCreation === "owners" && !person.canManageAgents) return false;
  return agent === undefined || agent.createdBy === person.userId;
}
