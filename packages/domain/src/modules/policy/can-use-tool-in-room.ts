/** What decides whether an agent's run may use a Tool in a Room (#384), as read in one snapshot with the Room. */
export type ToolInRoomFacts = {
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
  /**
   * #757 (ADR-0082): `false` for a run of an agent suspended in the Room, which uses no Tool there. Absent outside a
   * run, where only the Room's active agents are asked about.
   */
  agentActive?: boolean;
  /**
   * #755 (ADR-0082): the Collections the agent reaches in the Room now: in a run, those its agent brought (and an
   * admin's links, until K6); outside a run, where no agent is asked about, every Collection of the Room.
   */
  collectionIds: string[];
};

/** #422: why a Tool does not apply in a Room, in the order Room settings explains it; `null` when it does. */
type ToolRefusalInRoom =
  | "agent_not_active"
  | "not_given"
  | "retired"
  | "needs_reconnecting"
  | "audience_not_in_room"
  | "no_own_account";

/**
 * #384 (P6, ADR-0064): a run may use a Tool in a Room when its agent version has it, it is active, its account does not
 * need reconnecting, and its audience is the workspace (`null`) or one of the Collections the agent reaches there. #625 (ADR-0078): a
 * personal Tool, in a run, also needs the account of who asked for it, connected and not refused; never the workspace's
 * nor another person's. #422: the reason when it may not, the one rule the run and Room settings both read.
 */
// Outside a run, with no agent asked about, the agent's state is no reason.
export function toolRefusalInRoom(
  facts: Omit<ToolInRoomFacts, "agentActive">,
): Exclude<ToolRefusalInRoom, "agent_not_active"> | null;
export function toolRefusalInRoom(facts: ToolInRoomFacts): ToolRefusalInRoom | null;
export function toolRefusalInRoom(facts: ToolInRoomFacts): ToolRefusalInRoom | null {
  const { tool } = facts;
  if (facts.agentActive === false) return "agent_not_active";
  if (!facts.agentHasTool) return "not_given";
  if (tool.status !== "active") return "retired";
  if (tool.needsReconnecting) return "needs_reconnecting";
  if (tool.audienceCollectionId !== null && !facts.collectionIds.includes(tool.audienceCollectionId))
    return "audience_not_in_room";
  if (tool.accountMode === "personal" && facts.requesterAccount !== undefined && facts.requesterAccount !== "connected")
    return "no_own_account";
  return null;
}

/** Whether a run may use the Tool in the Room now; read again at each call, as the search reads the Room (ADR-0048). */
export function canUseToolInRoom(facts: ToolInRoomFacts): boolean {
  return toolRefusalInRoom(facts) === null;
}
