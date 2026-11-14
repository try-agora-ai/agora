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
import { callAudioUrl } from "./call-audio.ts";
import { type CallView, readCallView } from "./call-view.ts";
import { findActiveCallOfRoom, findCall, insertCall, setCallAgentBot } from "./calls.repo.ts";
import { endCallWhenEveryBotLeft } from "./end-call.ts";

type StartCallError =
  | RoomNotFound
  | { code: "calls_unavailable" }
  | { code: "forbidden" }
  | { code: "room_archived" }
  | { code: "agent_not_found" }
  | { code: "call_in_progress" }
  | { code: "event_id_conflict" };

/**
 * #1043: an admin of the Room brings agents of it to a Google Meet call, one bot each. The call and its `call.started`
 * commit together under the Room's lock, one active call per Room; then each bot is sent, and one the meeting bot
 * refuses is marked failed without undoing the call. Whoever started it is the requester of every run of the call.
 */
export async function startCall(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "runLauncher">,
  auth: AuthContext,
  input: { roomId: string; meetingUrl: string; agentIds: string[]; eventId: string; joinAt?: Date },
): Promise<Result<CallView, StartCallError>> {
  const services = deps.calls;
  const webhookUrl = services?.webhookUrl;
  if (services === undefined || webhookUrl === undefined) return err({ code: "calls_unavailable" });
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (access.value.archived) return err({ code: "room_archived" });
  if (!canStartCall(auth, { ...access.value, meetingBotConfigured: true })) return err({ code: "forbidden" });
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
      payload: { callId, agentIds, platform: "google_meet" },
    },
    {
      authorize: async () => ok(undefined),
      // Under the Room's lock: two starts at once find each other, and the unique index backs it.
      change: async (tx) => {
        if (await findActiveCallOfRoom(tx, auth, input.roomId)) return err({ code: "call_in_progress" });
        await insertCall(
          tx,
          auth,
          { id: callId, roomId: input.roomId, startedBy: auth.userId, meetingUrl: input.meetingUrl, createdAt: now },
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

  const audioOf = (callAgentId: string) => {
    const audioUrl = callAudioUrl(services, { workspaceId: auth.workspaceId, callAgentId });
    if (audioUrl === undefined) return {};
    // #1043 (listening): with a transcriber, the bot also sends each participant's audio on its socket.
    return services.transcriber === undefined ? { audioUrl } : { audioUrl, participantAudio: true };
  };
  await Promise.all(
    callAgents.map(async (one) => {
      const name = agents.get(one.agentId)?.name ?? "Agent";
      try {
        const { botRef } = await services.meetingBot.join({
          meetingUrl: input.meetingUrl,
          botName: name,
          webhookUrl,
          otherBotNames: callAgents.flatMap((other) =>
            other.agentId === one.agentId ? [] : [agents.get(other.agentId)?.name ?? ""],
          ),
          ...(input.joinAt === undefined ? {} : { joinAt: input.joinAt }),
          ...audioOf(one.id),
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
