import type { AuthContext } from "../../platform/auth-context.ts";
import { canPostMessage } from "./can-post-message.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/** ADR-0117: what a Routine's permissions read of it. */
export type RoutineFacts = { createdBy: string };

/**
 * ADR-0117: who sees a Routine, pauses, resumes or deletes it: whoever created it, and an Owner, who answers for the
 * workspace. Anyone else does not know it exists (404).
 */
export function canManageRoutine(actor: AuthContext, routine: RoutineFacts): boolean {
  return actor.userId === routine.createdBy || actor.role === "owner";
}

/**
 * ADR-0117: who changes what a Routine says, runs it now or gets a new webhook token: only whoever created it, since
 * every request goes to the Room in their name.
 */
export function canEditRoutine(actor: AuthContext, routine: RoutineFacts): boolean {
  return actor.userId === routine.createdBy;
}

/**
 * ADR-0117: a Routine is created by whoever could ask the agent in the Room themselves: an active member of a shared
 * Room that is not archived, with the agent in it and not archived.
 */
export function canCreateRoutine(
  actor: AuthContext,
  facts: RoomAccessFacts & { archived: boolean; personal: boolean; agentAvailable: boolean },
): boolean {
  return canPostMessage(actor, facts) && !facts.archived && !facts.personal && facts.agentAvailable;
}
