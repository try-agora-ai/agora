import { type AgentManagerFacts, canCreateAgent } from "./can-manage-agents.ts";
import { type ToolInRoomFacts, toolRefusalInRoom } from "./can-use-tool-in-room.ts";

/**
 * #1404 (ADR-0167): why the search of operations names an operation of the agent version's own Tools that the run
 * cannot call in the Room now, and so who resolves it: an Owner reconnects the Tool's account, or turns the operation
 * back on.
 */
export type UnavailableOperationReason = "needs_reconnecting" | "turned_off";

/**
 * #1404 (ADR-0167): whether the search names this operation as one that exists but is not available in the Room, and
 * why. Only of a Tool the agent version has, active, whose audience the agent reaches in the Room: a Tool of a
 * Collection the Room does not have is never named there, since the Room's people need not be its audience (two
 * audiences in one workspace); a retired Tool, or one of a suspended agent, neither. `null` when it is not named.
 */
export function unavailableOperationReason(
  facts: ToolInRoomFacts & { operationOff: boolean },
): UnavailableOperationReason | null {
  // Every other reason first, as if the account did not need reconnecting: those keep the Tool unnamed.
  const other = toolRefusalInRoom({ ...facts, tool: { ...facts.tool, needsReconnecting: false } });
  if (other !== null && other !== "no_own_account") return null;
  if (facts.tool.needsReconnecting) return "needs_reconnecting";
  return facts.operationOff ? "turned_off" : null;
}

/** #1404: the facts that decide whether the search tells the agent of a Tool of the workspace it was not given. */
type SuggestToolFacts = {
  tool: { status: "active" | "retired"; audienceCollectionId: string | null };
  agentHasTool: boolean;
  /** Who asked for the run, as the choice of an agent's Tools sees them; `undefined` when no longer in the workspace. */
  requester: AgentManagerFacts | undefined;
  /** Each person active in the Room, likewise: all of them read what the agent answers. */
  roomPeople: ReadonlyArray<AgentManagerFacts | undefined>;
  /** ADR-0123: a Routine sent the request, so nobody in the conversation asked for the run. */
  byRoutine: boolean;
};

/**
 * #1404 (ADR-0167, D5(b)): whether the search may name a Tool of the workspace the agent version does not have, so the
 * agent tells who asked to ask an Owner for it. Only an active Tool for the whole workspace; only to a run a person
 * asked for, not a Routine; and only when who asked and every person of the Room see the workspace's Tools by name,
 * as whoever picks an agent's Tools does (`canCreateAgent`, `listAgentToolChoices`). Anyone else gets nothing, as for
 * a Tool that does not exist (the 404 rule).
 */
export function canSuggestToolInRoom(facts: SuggestToolFacts): boolean {
  if (facts.byRoutine || facts.agentHasTool) return false;
  if (facts.tool.status !== "active" || facts.tool.audienceCollectionId !== null) return false;
  const seesTools = (person: AgentManagerFacts | undefined) => person !== undefined && canCreateAgent(person);
  return seesTools(facts.requester) && facts.roomPeople.every(seesTools);
}
