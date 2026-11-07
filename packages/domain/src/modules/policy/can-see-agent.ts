import { type CollectionAccessFacts, missingCollections } from "./missing-collections.ts";

/**
 * #945 (as in Dust: the knowledge an agent uses decides who sees it): whether the person finds the agent outside the
 * Rooms (the catalog of Agents, the pickers that read it, its own address, the agent offered to a Room). The rule of
 * using it in a personal chat (#760): the person reads every active Collection of its current version, so an Owner
 * sees every agent, and an agent without a restricted Collection is seen by everyone in the workspace. Whoever cannot
 * see it gets the answer of one that does not exist. Inside a Room, ADR-0082 decides instead.
 */
export function canSeeAgent(person: CollectionAccessFacts, agentCollectionIds: readonly string[]): boolean {
  return person.role !== null && missingCollections(person, agentCollectionIds).length === 0;
}
