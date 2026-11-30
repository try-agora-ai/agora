import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { type AgentManagerFacts, canCreateAgent } from "./can-manage-agents.ts";

/**
 * #1405: whether the person sees an agent's request for a Tool, on its card in the Room: the Tool's name and the reason
 * the agent gave. Only an active member of the Room (the reason is its content; an Owner who reads the Room without
 * being in it does not), who sees the workspace's Tools by name, as whoever picks an agent's Tools does
 * (`canCreateAgent`, as `canSuggestToolInRoom` asked when the request was made), and only while the Tool is still for
 * the whole workspace: moved to a Collection's audience, the Room's people need not be its audience. Read again at each
 * read. Anyone else sees nothing of it.
 */
export function canSeeToolRequest(facts: {
  viewer: AgentManagerFacts | undefined;
  activeMember: boolean;
  tool: { audienceCollectionId: string | null };
}): boolean {
  if (!facts.activeMember || facts.tool.audienceCollectionId !== null) return false;
  return facts.viewer !== undefined && canCreateAgent(facts.viewer);
}

/**
 * #1405: whether the person decides an agent's request for a Tool, which gives the agent a new version with it. Only
 * an Owner, with the role read from the database under the workspace row: the issue's "Nada é concedido sem uma pessoa
 * autorizada", as only an Owner manages the Tools (`canManageTools`).
 */
export function canDecideToolRequest(person: { role: WorkspaceRole }): boolean {
  return person.role === "owner";
}
