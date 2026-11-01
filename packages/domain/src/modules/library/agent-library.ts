import { agentCollections } from "./agent-collections.ts";
import { agentKnowledge } from "./agent-knowledge.ts";
import { agentSkills } from "./agent-skills.ts";
import { agentTools } from "./agent-tools.ts";

/**
 * `deps` with what the agents' use cases take of the Library, which sits above them: the Tools (ADR-0064), the Skills
 * (#644) and the Collections (ADR-0082) of their versions, and the Collections they bring into a Room (#754).
 */
export const withAgentLibrary = <T extends object>(deps: T) => ({
  ...deps,
  agentTools,
  agentSkills,
  agentCollections,
  agentKnowledge,
});
