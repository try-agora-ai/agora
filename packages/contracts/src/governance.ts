import { z } from "zod";

// Manage → Governance (#948): the workspace's rules, which only Owners read and change.

/**
 * "Who can create agents": `everyone`, the default of a new workspace, or `owners`, where a member creates them only
 * when an Owner allowed it in Members ("Allow creating agents").
 */
const AgentCreation = z.enum(["everyone", "owners"]);

/** Response of `GET /governance` and `PUT /governance`. */
export const GovernanceResponse = z.strictObject({ agentCreation: AgentCreation });
export type GovernanceResponse = z.infer<typeof GovernanceResponse>;

export const GovernanceBody = z.strictObject({ agentCreation: AgentCreation });
