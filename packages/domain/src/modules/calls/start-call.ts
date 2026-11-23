import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { EMPTY_GATE_STATE } from "../participation/index.ts";
import { canStartCall } from "../policy/index.ts";
import { appendEvent, listRoomAgentIds, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { callRoomName } from "./call-room.ts";
import { type CallView, readCallView } from "./call-view.ts";
import { findActiveCallOfRoom, findCall, insertCall, setCallAgentBot } from "./calls.repo.ts";
import { closeCallRoomOrLog, endCallBySystem, endCallWhenEveryBotLeft } from "./end-call.ts";

/**
 * Where the call happens: inside the Room through the call media, or in the Google Meet meeting through the meeting
 * bot. Null when what that needs is not configured on this server.
 */
function mediaOf(deps: Pick<Deps, "calls" | "callMedia">, meetingUrl: string | undefined) {
  if (meetingUrl === undefined) {
    return deps.callMedia === undefined ? null : { platform: "livekit" as const, callMedia: deps.callMedia };
  }
  const services = deps.calls;
  const webhookUrl = services?.webhookUrl;
  const meetingBot = services?.meetingBot;
  if (services === undefined || webhookUrl === undefined || meetingBot === undefined) return null;
  return { platform: "google_meet" as const, meetingUrl, services, meetingBot, webhookUrl };
}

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
 * With one, it is a Google Meet call: each bot is sent, and one the meeting bot refuses is marked failed without
 * undoing the call.
 */
export async function startCall(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "callMedia" | "runLauncher">,
  auth: AuthContext,
  input: { roomId: string; meetingUrl?: string; agentIds: string[]; eventId: string; joinAt?: Date },
): Promise<Result<CallView, StartCallError>> {
  const media = mediaOf(deps, input.meetingUrl);
  if (media === null) return err({ code: "calls_unavailable" });
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (access.value.archived) return err({ code: "room_archived" });
  if (!canStartCall(auth, { ...access.value, callsConfigured: true })) return err({ code: "forbidden" });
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
            meetingUrl: media.platform === "google_meet" ? media.meetingUrl : null,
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
    // #1217: the call's workflow takes the call's lines (the gate, the floor) and writes its notes when it ends.
    try {
      await deps.calls?.sessions?.watch({ callId, workspaceId: auth.workspaceId });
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

  const { meetingUrl, services, meetingBot, webhookUrl } = media;
  await Promise.all(
    callAgents.map(async (one) => {
      const name = agents.get(one.agentId)?.name ?? "Agent";
      try {
        const { botRef } = await meetingBot.join({
          meetingUrl,
          botName: name,
          webhookUrl,
          otherBotNames: callAgents.flatMap((other) =>
            other.agentId === one.agentId ? [] : [agents.get(other.agentId)?.name ?? ""],
          ),
          ...(input.joinAt === undefined ? {} : { joinAt: input.joinAt }),
        });
        await setCallAgentBot(deps.db, auth, one.id, { botRef, state: "joining" });
      } catch (error) {
        deps.logger.warn("call bot join failed", {
          callId: toPublicId("call", callId),
          agentId: toPublicId("agent", one.agentId),
          ...errorFields(error),
        });
        await setCallAgentBot(deps.db, auth, one.id, { botRef: null, state: "failed" });
      }
    }),
  );
  // No bot could even be sent: the call ends now instead of waiting for the join deadline.
  await endCallWhenEveryBotLeft(deps, auth, callId);
  // #1043: the call's workflow starts now, to give up on a bot that is not in the call by the join deadline, counted
  // from the time it joins (now, or the invite's time).
  try {
    await services.sessions?.watch({
      callId,
      workspaceId: auth.workspaceId,
      ...(input.joinAt === undefined ? {} : { joinAt: input.joinAt.getTime() }),
    });
  } catch (error) {
    deps.logger.warn("call session not started", { callId: toPublicId("call", callId), ...errorFields(error) });
  }
  deps.logger.info("call started", {
    callId: toPublicId("call", callId),
    roomId: toPublicId("room", input.roomId),
    agents: agentIds.length,
  });
  return ok(await readCallView(deps.db, auth, stored, deps.clock.now()));
}
