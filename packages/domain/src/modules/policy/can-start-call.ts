import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * #1043: whether the person brings agents of the Room to a Google Meet call: an active admin of a Room that is not
 * archived, and only where a meeting bot is configured. They become the requester of every run of the call.
 */
export function canStartCall(
  _actor: AuthContext,
  facts: RoomAccessFacts & { archived: boolean; meetingBotConfigured: boolean },
): boolean {
  return (
    facts.meetingBotConfigured &&
    !facts.archived &&
    facts.membership?.status === "active" &&
    facts.membership.role === "admin"
  );
}

/** #1043: whether the person ends a call of the Room: who started it, or an active admin of the Room. */
export function canEndCall(actor: AuthContext, facts: RoomAccessFacts & { startedBy: string }): boolean {
  if (facts.membership?.status !== "active") return false;
  return facts.startedBy === actor.userId || facts.membership.role === "admin";
}
