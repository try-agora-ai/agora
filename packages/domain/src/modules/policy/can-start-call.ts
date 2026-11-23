import type { CallPlatform } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { MeetingGatewayState } from "../../ports/meeting-gateway.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * #1043: whether the person starts a call of the Room with its agents: an active admin of a Room that is not archived,
 * and only where calls are configured (#1214: the call media, ADR-0138). They become the requester of every run of
 * the call.
 */
export function canStartCall(
  _actor: AuthContext,
  facts: RoomAccessFacts & { archived: boolean; callsConfigured: boolean },
): boolean {
  return (
    facts.callsConfigured &&
    !facts.archived &&
    facts.membership?.status === "active" &&
    facts.membership.role === "admin"
  );
}

/**
 * #1230 (ADR-0143): whether the person brings agents of the Room to an external meeting (Google Meet, Zoom, Teams):
 * any active member of a Room that is not archived, not only an admin, and only where external meetings are
 * configured (the meeting gateway and the call media). They become the requester of every run of the call.
 */
export function canBringAgentToMeeting(
  _actor: AuthContext,
  facts: RoomAccessFacts & { archived: boolean; callsConfigured: boolean },
): boolean {
  return facts.callsConfigured && !facts.archived && facts.membership?.status === "active";
}

/** #1043: whether the person ends a call of the Room: who started it, or an active admin of the Room. */
export function canEndCall(actor: AuthContext, facts: RoomAccessFacts & { startedBy: string }): boolean {
  if (facts.membership?.status !== "active") return false;
  return facts.startedBy === actor.userId || facts.membership.role === "admin";
}

/**
 * #1214 (ADR-0138): whether the person gets into the Room's call: an active member of the Room, whatever their role.
 * An Owner who is not in the Room does not, as in every other policy of a Room.
 */
export function canJoinCall(_actor: AuthContext, facts: RoomAccessFacts): boolean {
  return canStayInCall(facts);
}

/**
 * #1268: whether a person the media server let into the Room's call stays there: who may join it, now. A token still
 * valid outlives a removal or a suspension; the Room, not the token, decides.
 */
export function canStayInCall(facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active";
}

/**
 * #1216 (ADR-0140): whether what a person says in the call is written to the Room as theirs: an active member of the
 * Room, as who may be in it. Decided under the Room's lock, so a member removed meanwhile is not written after.
 */
export function canBeHeardInCall(facts: RoomAccessFacts): boolean {
  return facts.membership?.status === "active";
}

/**
 * #1255: whether what an external speaker (someone in an external meeting, by the name it shows) says is written to the
 * Room: only in a call in an external meeting, only once the meeting gateway is in it (`in_call`, so the notice was
 * given there), and never after someone asked to stop the transcription. Decided under the Room's lock.
 */
export function canBeHeardInExternalCall(facts: {
  platform: CallPlatform;
  meetingState: MeetingGatewayState | null;
  transcriptionPaused: boolean;
}): boolean {
  return facts.platform !== "livekit" && facts.meetingState === "in_call" && !facts.transcriptionPaused;
}
