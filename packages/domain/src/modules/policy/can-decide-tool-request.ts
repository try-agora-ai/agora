import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { type AgentManagerFacts, canCreateAgent } from "./can-manage-agents.ts";

/**
 * #1405: whether the person sees an agent's request for a Tool, on its card in the Room: the Tool's name and the reason
 * the agent gave. Only who reads the Room (the reason is its content) and sees the workspace's Tools by name, as whoever
 * picks an agent's Tools does (`canCreateAgent`, as `canSuggestToolInRoom` asked when the request was made). Read again
 * at each read: a person who stops creating agents, or leaves the Room, stops seeing it. Anyone else sees nothing.
 */
export function canSeeToolRequest(facts: { viewer: AgentManagerFacts | undefined; readsRoom: boolean }): boolean {
  return facts.readsRoom && facts.viewer !== undefined && canCreateAgent(facts.viewer);
}

/**
 * #1405: whether the person decides an agent's request for a Tool, which gives the agent a new version with it. Only
 * an Owner, with the role read from the database under the workspace row: the issue's "Nada é concedido sem uma pessoa
 * autorizada", as only an Owner manages the Tools (`canManageTools`).
 */
export function canDecideToolRequest(person: { role: WorkspaceRole }): boolean {
  return person.role === "owner";
}
