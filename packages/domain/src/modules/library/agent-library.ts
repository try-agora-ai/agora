import { agentCollections } from "./agent-collections.ts";
import { agentKnowledge } from "./agent-knowledge.ts";
import { agentRooms } from "./agent-rooms.ts";
import { agentSkills } from "./agent-skills.ts";
import { agentTools } from "./agent-tools.ts";
import { findCreator, holdCreator } from "./creators.ts";
import { listAgentGroupMembers } from "./governance.repo.ts";

/**
 * `deps` with what the agents' use cases take of the Library, which sits above them: the Tools (ADR-0064), the Skills
 * (#644) and the Collections (ADR-0082) of their versions, who manages them by the groups of Governance (#996) and who is in those groups, for People (#1115), the
 * Collections they bring into a Room (#754), and what a change of their knowledge writes in their Rooms (#757).
 */
export const withAgentLibrary = <T extends object>(deps: T) => ({
  ...deps,
  agentTools,
  agentSkills,
  agentCollections,
  agentCreators: { find: findCreator, hold: holdCreator },
  agentGroupMembers: listAgentGroupMembers,
  agentKnowledge,
  agentRooms,
});
