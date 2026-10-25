/** What decides whether an agent's run may use a Tool in a Room (#384), as read in one snapshot with the Room. */
type ToolInRoomFacts = {
  tool: { status: "active" | "retired"; audienceCollectionId: string | null; needsReconnecting: boolean };
  /** Whether the run's agent version was given the Tool (P8): choosing it grants nothing by itself. */
  agentHasTool: boolean;
  /** The Collections linked to the Room now. */
  roomCollectionIds: string[];
};

/**
 * #384 (P6, ADR-0064): a run may use a Tool in a Room when its agent version has it, it is active, its account does not
 * need reconnecting, and its audience is the workspace (`null`) or one of the Room's Collections. Every Tool is of a
 * shared account for now; a personal one is out of the epic. Read again at each call, as the search reads the Room's
 * Collections (ADR-0048).
 */
export function canUseToolInRoom(facts: ToolInRoomFacts): boolean {
  const { tool } = facts;
  if (!facts.agentHasTool || tool.status !== "active" || tool.needsReconnecting) return false;
  return tool.audienceCollectionId === null || facts.roomCollectionIds.includes(tool.audienceCollectionId);
}
