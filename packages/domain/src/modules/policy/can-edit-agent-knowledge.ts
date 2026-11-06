import { type AgentManagerFacts, canManageAgents } from "./can-manage-agents.ts";
import { canSeeCollection } from "./can-see-collection.ts";

/**
 * ADR-0082: whether the person saves an agent with its knowledge: they manage it (`canManageAgents`; without `agent`,
 * they create agents) and read every Collection of its current version and of the new one. Otherwise a save would let
 * someone hand over, or quietly keep, knowledge they cannot see.
 */
export function canEditAgentKnowledge(
  person: AgentManagerFacts,
  agent: { createdBy: string } | undefined,
  collections: Array<{ hasActiveGrant: boolean; audience?: string }>,
): boolean {
  return canManageAgents(person, agent) && collections.every((collection) => canSeeCollection(person, collection));
}
