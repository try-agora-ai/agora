import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findFirstCallUtteranceAt, findRoomName } from "../rooms/index.ts";
import type { MeetingFacts } from "../runs/index.ts";
import { findCall, findInviteStartsOfCalls } from "./calls.repo.ts";
import { presentKey } from "./receive-bot-event.ts";
import { MEETING_ROOM_PREFIX } from "./receive-calendar-invite.ts";

/**
 * #1043: what a call's run knows of its meeting. It started at the calendar event's time for a call an invite
 * scheduled (the call itself was made when the invite arrived), or at its first line if a bot let in early heard one
 * before; else when the call was started. Who is in it, by the
 * names the call shows, sorted. The title only for a call an invite made: the invite's title is not kept, but the Room
 * made for it is named after it, unless someone renamed it. None for a call not of the caller's workspace.
 */
export async function readMeetingFacts(
  deps: Pick<Deps, "db" | "redis" | "clock">,
  auth: AuthContext,
  callId: string,
): Promise<MeetingFacts | null> {
  const found = await findCall(deps.db, auth, callId);
  if (!found) return null;
  const invited = (await findInviteStartsOfCalls(deps.db, auth, [callId])).get(callId);
  const [present] = await deps.redis.readExpiringSets([presentKey(callId)], deps.clock.now().getTime());
  const roomName = invited === undefined ? undefined : await findRoomName(deps.db, auth, found.roomId);
  const title = roomName?.startsWith(MEETING_ROOM_PREFIX) ? roomName.slice(MEETING_ROOM_PREFIX.length) : null;
  const firstLine =
    invited === undefined ? undefined : await findFirstCallUtteranceAt(deps.db, auth, found.roomId, callId);
  const startedAt =
    invited === undefined ? found.createdAt : firstLine !== undefined && firstLine < invited ? firstLine : invited;
  return {
    startedAt,
    present: [...(present ?? [])].sort((a, b) => a.localeCompare(b, "en")),
    title,
  };
}
