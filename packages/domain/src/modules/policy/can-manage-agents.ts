import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Governance → "Who can create agents" and "Who can create Skills": `everyone`, `owners`, or `groups`, the Owners and
 * the people of the groups an Owner chose (#948, #996).
 */
export type CreationRule = "everyone" | "owners" | "groups";

/** Governance → "Who can create agents" (#948): with `owners` and `groups`, also the members an Owner allowed. */
export type AgentCreation = CreationRule;

/** A person of the workspace as the permission to manage agents sees them. */
export type AgentManagerFacts = {
  userId: string;
  role: WorkspaceRole;
  canManageAgents: boolean;
  agentCreation: AgentCreation;
  /** Whether they are in an active group chosen for "Who can create agents" (#996). */
  inAgentGroup: boolean;
};

/**
 * Whether the person creates agents: an Owner always; anyone else when the workspace lets everyone create them
 * (#948), when an Owner allowed them (`can_manage_agents`, #10), or, with `groups`, when they are in a chosen group
 * (#996).
 */
export function canCreateAgent(person: AgentManagerFacts): boolean {
  if (person.role === "owner" || person.agentCreation === "everyone" || person.canManageAgents) return true;
  return person.agentCreation === "groups" && person.inAgentGroup;
}

/**
 * The one rule of the catalog of agents (#16). Without `agent`, whether the person creates agents (`canCreateAgent`).
 * With `agent`, whether they edit, archive and restore it: an Owner any agent; anyone else only the ones they created,
 * and only while they still could create one. A published agent can be added to other people's Rooms and spends on
 * models, so it needs someone answerable for it.
 */
export function canManageAgents(
  person: AgentManagerFacts,
  agent?: { createdBy: string; origin?: string | null },
): boolean {
  if (agent?.origin === "agora") return false;
  if (person.role === "owner") return true;
  if (!canCreateAgent(person)) return false;
  return agent === undefined || agent.createdBy === person.userId;
}
