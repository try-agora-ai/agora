import { meetingPlatformOf, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { EMPTY_GATE_STATE } from "../participation/index.ts";
import { canBringAgentToMeeting, canStartCall } from "../policy/index.ts";
import { appendEvent, listRoomAgentIds, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { callRoomName } from "./call-room.ts";
import { type CallView, readCallView } from "./call-view.ts";
import { findActiveCallOfRoom, findCall, insertCall } from "./calls.repo.ts";
import { closeCallRoomOrLog, endCallBySystem, leaveMeetingOrLog } from "./end-call.ts";

/**
 * Where the call happens: inside the Room through the call media, or (#1230, ADR-0143) in an external meeting through
 * the meeting gateway, which carries the meeting into the call's room of the call media. Null when what that needs is
 * not configured on this server, or the link is of no platform we take.
 */
function mediaOf(deps: Pick<Deps, "callMedia" | "meetingGateway">, meetingUrl: string | undefined) {
  if (deps.callMedia === undefined) return null;
  if (meetingUrl === undefined) return { platform: "livekit" as const, callMedia: deps.callMedia };
  const platform = meetingPlatformOf(meetingUrl);
  if (deps.meetingGateway === undefined || platform === null) return null;
  return { platform, meetingUrl, callMedia: deps.callMedia, gateway: deps.meetingGateway };
}

/**
 * How long the gateway's token admits it to the call's room: the wait for the host is up to 10 minutes; a scheduled
 * meeting adds the time until it starts. The token only admits: a gateway that is in keeps its place.
 */
const GATEWAY_TOKEN_TTL_SECONDS = 15 * 60;

type StartCallError =
  | RoomNotFound
  | { code: "calls_unavailable" }
  | { code: "forbidden" }
  | { code: "room_archived" }
  | { code: "agent_not_found" }
  | { code: "call_in_progress" }
  | { code: "event_id_conflict" };

/**
 * #1043: an admin of the Room starts a call with agents of it. The call and its `call.started` commit together under
 * the Room's lock, one active call per Room; whoever started it is the requester of every run of the call.
 * #1214 (ADR-0138): without a meeting link the call is inside the Room, in a room of the call media named after it.
 * #1230 (ADR-0143): with one, any active member brings the agents to that external meeting: the call's room opens as
 * well, and the meeting gateway is sent to the meeting with a token for that room. A gateway that does not take it
 * ends the call.
 */
export async function startCall(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "callMedia" | "meetingGateway" | "runLauncher">,
  auth: AuthContext,
  input: { roomId: string; meetingUrl?: string; agentIds: string[]; eventId: string; joinAt?: Date },
): Promise<Result<CallView, StartCallError>> {
  const media = mediaOf(deps, input.meetingUrl);
  if (media === null) return err({ code: "calls_unavailable" });
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (access.value.archived) return err({ code: "room_archived" });
  const allowed = media.platform === "livekit" ? canStartCall : canBringAgentToMeeting;
  if (!allowed(auth, { ...access.value, callsConfigured: true })) return err({ code: "forbidden" });
  const agentIds = [...new Set(input.agentIds)];
  const inRoom = new Set(await listRoomAgentIds(deps.db, auth, input.roomId));
  const agents = await findAgentSummaries(deps.db, auth, agentIds);
  if (agentIds.some((agentId) => !inRoom.has(agentId) || agents.get(agentId)?.archived !== false)) {
    return err({ code: "agent_not_found" });
  }

  const now = deps.clock.now();
  const callId = uuidv7(now);
  const callAgents = agentIds.map((agentId) => ({ id: uuidv7(now), agentId, gate: EMPTY_GATE_STATE }));
  const appended = await appendEvent<{ code: "call_in_progress" }>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "call.started",
      author: { type: "user", id: auth.userId },
      payload: { callId, agentIds, platform: media.platform },
    },
    {
      authorize: async () => ok(undefined),
      // Under the Room's lock: two starts at once find each other, and the unique index backs it.
      change: async (tx) => {
        if (await findActiveCallOfRoom(tx, auth, input.roomId)) return err({ code: "call_in_progress" });
        await insertCall(
          tx,
          auth,
          {
            id: callId,
            roomId: input.roomId,
            startedBy: auth.userId,
            platform: media.platform,
            meetingUrl: media.platform === "livekit" ? null : media.meetingUrl,
            createdAt: now,
          },
          callAgents,
        );
        return ok(undefined);
      },
    },
  );
  if (!appended.ok) return appended;
  const event = appended.value.event;
  if (event.type !== "call.started") return err({ code: "event_id_conflict" });
  const stored = await findCall(deps.db, auth, event.payload.callId);
  if (!stored) throw new Error("A started call was not found");
  if (appended.value.resent) return ok(await readCallView(deps.db, auth, stored, deps.clock.now()));

  if (media.platform === "livekit") {
    // The agents stay `joining` until the call's voice bridge brings them in (#1216).
    try {
      await media.callMedia.openRoom(callRoomName(callId));
    } catch (error) {
      // No room, no call: it ends now, written by the system, instead of leaving people a call they cannot enter.
      deps.logger.warn("call room not opened", { callId: toPublicId("call", callId), ...errorFields(error) });
      await endCallBySystem(deps, auth, callId);
      return err({ code: "calls_unavailable" });
    }
    // The call may have ended while its room opened, and that end found no room to close: close it now. An end
    // after this read finds the room open, and closes it itself.
    const now = await findCall(deps.db, auth, callId);
    if (now === undefined) throw new Error("A started call was not found");
    if (now.state !== "active") await closeCallRoomOrLog(deps, now);
    // #1217: the call's workflow takes the call's lines (the gate, the floor) and writes its notes when it ends. A call
    // that ended meanwhile was told so, which started its workflow already.
    try {
      if (now.state === "active") await deps.calls?.sessions?.watch({ callId, workspaceId: auth.workspaceId });
    } catch (error) {
      // The first line starts it as well (signal-with-start).
      deps.logger.warn("call session not started", { callId: toPublicId("call", callId), ...errorFields(error) });
    }
    deps.logger.info("call started", {
      callId: toPublicId("call", callId),
      roomId: toPublicId("room", input.roomId),
      platform: "livekit",
      agents: agentIds.length,
    });
    return ok(await readCallView(deps.db, auth, now, deps.clock.now()));
  }

  const ids = { callId: toPublicId("call", callId), roomId: toPublicId("room", input.roomId) };
  const room = callRoomName(callId);
  try {
    await media.callMedia.openRoom(room);
    const ttlSeconds =
      GATEWAY_TOKEN_TTL_SECONDS +
      (input.joinAt === undefined ? 0 : Math.max(0, Math.ceil((input.joinAt.getTime() - now.getTime()) / 1000)));
    const token = await media.callMedia.joinToken({
      room,
      identity: `meeting_${callId}`,
      name: "Meeting",
      kind: "meeting",
      ttlSeconds,
    });
    await media.gateway.attend({
      callId,
      meetingUrl: media.meetingUrl,
      agentNames: agentIds.map((agentId) => agents.get(agentId)?.name ?? "Agent"),
      livekit: { url: media.callMedia.url, room, token },
    });
  } catch (error) {
    // No gateway in the meeting, no call: it ends now, written by the system, and its room closes with it.
    deps.logger.warn("call meeting not attended", { ...ids, platform: media.platform, ...errorFields(error) });
    await endCallBySystem(deps, auth, callId);
    return err({ code: "calls_unavailable" });
  }
  // The call may have ended while the gateway was being sent, and that end found it not there yet: take it out and close
  // the room now. An end after this read finds the gateway in, and takes it out itself.
  const after = await findCall(deps.db, auth, callId);
  if (after === undefined) throw new Error("A started call was not found");
  if (after.state !== "active") {
    await leaveMeetingOrLog(deps, after);
    await closeCallRoomOrLog(deps, after);
  }
  deps.logger.info("call started", { ...ids, platform: media.platform, agents: agentIds.length });
  return ok(await readCallView(deps.db, auth, after, deps.clock.now()));
}
