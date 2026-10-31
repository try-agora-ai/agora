/** What decides whether an agent's run may use a Tool in a Room (#384), as read in one snapshot with the Room. */
type ToolInRoomFacts = {
  tool: {
    status: "active" | "retired";
    audienceCollectionId: string | null;
    needsReconnecting: boolean;
    /** #625: shared when absent. */
    accountMode?: "shared" | "personal";
  };
  /**
   * #625 (ADR-0078): for a run, the account of who asked for it on a personal Tool: theirs, connected or refused by the
   * server, or none. Absent outside a run (Room settings), which no person's account decides.
   */
  requesterAccount?: "connected" | "needs_reconnecting" | "missing";
  /** Whether the run's agent version was given the Tool (P8): choosing it grants nothing by itself. */
  agentHasTool: boolean;
  /** The Collections linked to the Room now. */
  roomCollectionIds: string[];
};

/** #422: why a Tool does not apply in a Room, in the order Room settings explains it; `null` when it does. */
type ToolRefusalInRoom = "not_given" | "retired" | "needs_reconnecting" | "audience_not_in_room" | "no_own_account";

/**
 * #384 (P6, ADR-0064): a run may use a Tool in a Room when its agent version has it, it is active, its account does not
 * need reconnecting, and its audience is the workspace (`null`) or one of the Room's Collections. #625 (ADR-0078): a
 * personal Tool, in a run, also needs the account of who asked for it, connected and not refused; never the workspace's
 * nor another person's. #422: the reason when it may not, the one rule the run and Room settings both read.
 */
export function toolRefusalInRoom(facts: ToolInRoomFacts): ToolRefusalInRoom | null {
  const { tool } = facts;
  if (!facts.agentHasTool) return "not_given";
  if (tool.status !== "active") return "retired";
  if (tool.needsReconnecting) return "needs_reconnecting";
  if (tool.audienceCollectionId !== null && !facts.roomCollectionIds.includes(tool.audienceCollectionId))
    return "audience_not_in_room";
  if (tool.accountMode === "personal" && facts.requesterAccount !== undefined && facts.requesterAccount !== "connected")
    return "no_own_account";
  return null;
}

/** Whether a run may use the Tool in the Room now; read again at each call, as the search reads the Room (ADR-0048). */
export function canUseToolInRoom(facts: ToolInRoomFacts): boolean {
  return toolRefusalInRoom(facts) === null;
}
