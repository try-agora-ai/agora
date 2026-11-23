import { type CallEndReason, MeetingGatewayState, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { MeetingGateway } from "../../ports/meeting-gateway.ts";
import { findRoomName } from "../rooms/index.ts";
import { starterOf } from "./call-view.ts";
import { dangerouslyFindCallById, dangerouslyListActiveMeetingCalls } from "./calls.repo.ts";
import { endCallBySystem } from "./end-call.ts";

// #1243 (ADR-0144): our own meeting gateway (`apps/meeting-gateway`) asks for work. `attend` leaves the request in the
// API's Valkey, a free replica of the gateway takes it (`claimMeeting`), and from then on it tells the API where it is
// in the meeting (`reportMeetingState`), which answers whether the call wants it out. One meeting per replica comes
// from that: a replica that attends a meeting does not ask for another. The gateway has no database and no session:
// its token (checked by the route) lets it take any waiting meeting, by id, and nothing else.

type GatewayState = NonNullable<Awaited<ReturnType<MeetingGateway["state"]>>>;
type AttendInput = Parameters<MeetingGateway["attend"]>[0];

/** The meetings waiting for a gateway, oldest first; each with its request under `pendingKey`. */
const QUEUE_KEY = "meeting-gateway:queue";
const pendingKey = (callId: string) => `meeting-gateway:pending:${callId}`;
/** Where the gateway that took the call is, kept while it reports. */
const attendingKey = (callId: string) => `meeting-gateway:attending:${callId}`;
/** The call asked the gateway out; its next report hears it. */
const leaveKey = (callId: string) => `meeting-gateway:leave:${callId}`;
/** #1270: when the gateway last took or reported on the call, in ms; the sweep ends a call quiet too long. */
const heardKey = (callId: string) => `meeting-gateway:heard:${callId}`;
/** #1270: when a sweep first saw the call with no gateway; the call ends only if a later sweep still does. */
const goneKey = (callId: string) => `meeting-gateway:gone:${callId}`;
/**
 * Far longer than a replica takes between taking a request and stamping it: a call seen gone twice this far apart is
 * not one being taken in between, with no atomic step in the Valkey for both.
 */
const GONE_CONFIRM_MS = 30_000;

/** A request waits as long as the token in it admits to the call's room (start-call's GATEWAY_TOKEN_TTL_SECONDS). */
const PENDING_SECONDS = 15 * 60;
/** The gateway reports every few seconds: one quiet this long is gone, and the call no longer has it. */
const ATTENDING_SECONDS = 60;
/** Longer than any meeting is attended: a leave asked is heard however late the gateway reports. */
const LEAVE_SECONDS = 24 * 60 * 60;

const ENDS: Partial<Record<GatewayState, CallEndReason>> = {
  denied: "meeting_denied",
  failed: "meeting_failed",
  left: "meeting_left",
};

/**
 * Kept a day (the run worker's CALL_GATEWAY_QUIET_AFTER_MS is at most that): a gateway quiet that long is gone, and
 * the sweep counts from the call's start instead.
 */
async function heardNow(deps: Pick<Deps, "redis" | "clock">, callId: string) {
  await deps.redis.putExpiring(heardKey(callId), String(deps.clock.now().getTime()), LEAVE_SECONDS);
}

function readPending(raw: string): AttendInput | undefined {
  try {
    const value: AttendInput = JSON.parse(raw);
    return typeof value.callId === "string" && typeof value.meetingUrl === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** ADR-0143: the meeting gateway's port, served by a queue the gateway's replicas take from. */
export function queuedMeetingGateway(deps: Pick<Deps, "redis" | "clock">): MeetingGateway {
  return {
    async attend(input) {
      if ((await deps.redis.get(attendingKey(input.callId))) !== null) return;
      const now = deps.clock.now().getTime();
      // The link and the token stay only as long as the request can be taken (ADR-0143: the link is in no log).
      await deps.redis.putExpiring(pendingKey(input.callId), JSON.stringify(input), PENDING_SECONDS);
      await deps.redis.addToExpiringSet(
        QUEUE_KEY,
        input.callId,
        now + PENDING_SECONDS * 1000,
        2 * PENDING_SECONDS * 1000,
      );
    },
    async state(callId) {
      const attending = await deps.redis.get(attendingKey(callId));
      if (attending !== null) return MeetingGatewayState.parse(attending);
      return (await deps.redis.get(pendingKey(callId))) === null ? null : "joining";
    },
    async leave(callId) {
      await deps.redis.take(pendingKey(callId));
      await deps.redis.removeFromExpiringSet(QUEUE_KEY, callId);
      await deps.redis.putExpiring(leaveKey(callId), "1", LEAVE_SECONDS);
    },
  };
}

/** A meeting a replica of the gateway took: where to go, as whom, what to say there, and the call's room. */
export type MeetingAssignment = {
  callId: string;
  meetingUrl: string;
  name: string;
  notice: string;
  livekit: { url: string; room: string; token: string };
};

/** ADR-0143: the agents are shown as themselves and as AI, never hidden. */
const shownName = (agentNames: string[]) => `${agentNames.join(", ")} (Ágora IA)`;

/**
 * #1243: the notice sent in the meeting's chat once the gateway is let in: that an AI assistant of Ágora is there, that
 * it transcribes the meeting into a Room, and how to have it leave. It has no setting to turn it off.
 */
function noticeOf(agentNames: string[], roomName: string): string {
  const who = agentNames.join(", ");
  return (
    `Hi, I'm ${who}, an AI assistant from Ágora. I'm transcribing this meeting into the Room "${roomName}" in Ágora. ` +
    `To have me leave, write "leave" in this chat or remove me from the meeting.`
  );
}

/**
 * A free replica of the gateway takes the oldest meeting waiting, or null when none does. Each request is taken once,
 * whoever asks; one whose call ended meanwhile is dropped, and the next is tried.
 */
export async function claimMeeting(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
): Promise<MeetingAssignment | null> {
  const [queued = []] = await deps.redis.readExpiringSets([QUEUE_KEY], deps.clock.now().getTime());
  for (const callId of queued) {
    const raw = await deps.redis.take(pendingKey(callId));
    // #1270: stamped right after the take, before anything slower, so the sweep's two sightings never fall in between.
    // A replica stalled past them anyway hands over a call that ended, and its first report hears `leave`.
    if (raw !== null) await heardNow(deps, callId);
    await deps.redis.removeFromExpiringSet(QUEUE_KEY, callId);
    const pending = raw === null ? undefined : readPending(raw);
    if (pending === undefined) continue;
    const found = await dangerouslyFindCallById(deps.db, callId);
    if (found?.state !== "active" || found.platform === "livekit") continue;
    const auth = await starterOf(deps.db, { workspaceId: found.workspaceId }, found);
    if (auth === null) continue;
    await deps.redis.putExpiring(attendingKey(callId), "joining", ATTENDING_SECONDS);
    const roomName = (await findRoomName(deps.db, auth, found.roomId)) ?? "Room";
    deps.logger.info("meeting gateway claimed", { callId: toPublicId("call", callId), platform: found.platform });
    return {
      callId,
      meetingUrl: pending.meetingUrl,
      name: shownName(pending.agentNames),
      notice: noticeOf(pending.agentNames, roomName),
      livekit: pending.livekit,
    };
  }
  return null;
}

/**
 * The gateway tells where it is in the call's meeting, and hears whether the call wants it out. A refusal, a failure
 * or its leaving ends the call, written by the system with the reason, so the Room sees why. Not found for a call the
 * gateway did not take, or stopped reporting on.
 */
export async function reportMeetingState(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "callMedia" | "meetingGateway" | "runLauncher">,
  input: { callId: string; state: GatewayState },
): Promise<Result<{ leave: boolean }, { code: "call_not_found" }>> {
  const before = await deps.redis.get(attendingKey(input.callId));
  if (before === null) return err({ code: "call_not_found" });
  const found = await dangerouslyFindCallById(deps.db, input.callId);
  if (found === undefined || found.platform === "livekit") return err({ code: "call_not_found" });
  await deps.redis.putExpiring(attendingKey(input.callId), input.state, ATTENDING_SECONDS);
  await heardNow(deps, input.callId);
  if (before !== input.state) {
    // Only ids and states: who is in the meeting, and what is said there, never reach a log.
    deps.logger.info("meeting gateway state", { callId: toPublicId("call", input.callId), state: input.state });
  }
  const reason = ENDS[input.state];
  if (reason !== undefined) {
    await endCallBySystem(deps, { workspaceId: found.workspaceId }, input.callId, reason);
    return ok({ leave: true });
  }
  const asked = (await deps.redis.get(leaveKey(input.callId))) !== null;
  return ok({ leave: asked || found.state !== "active" });
}

/**
 * #1270 (ADR-0144): ends, written by the system with `meeting_failed`, each call in an external meeting whose gateway
 * has not reported on it for `quietForMs` (counted from the call's start when it never did) and whose request no longer
 * waits in the queue, seen so by two sweeps at least GONE_CONFIRM_MS apart: the gateway died in the meeting, or no replica took the request in time. Without it the call
 * stays active, and the Room refuses another. Ending twice is harmless, so replicas of the worker may race here.
 */
export async function endCallsWithoutGateway(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "callMedia" | "meetingGateway" | "runLauncher">,
  input: { quietForMs: number },
): Promise<void> {
  const now = deps.clock.now().getTime();
  const calls = await dangerouslyListActiveMeetingCalls(deps.db, new Date(now - input.quietForMs));
  for (const found of calls) {
    const heard = Number((await deps.redis.get(heardKey(found.id))) ?? found.createdAt.getTime());
    if ((await deps.redis.get(pendingKey(found.id))) !== null || now - heard < input.quietForMs) {
      await deps.redis.take(goneKey(found.id));
      continue;
    }
    const seen = await deps.redis.get(goneKey(found.id));
    if (seen === null) {
      await deps.redis.putExpiring(goneKey(found.id), String(now), LEAVE_SECONDS);
      continue;
    }
    if (now - Number(seen) < GONE_CONFIRM_MS) continue;
    try {
      await endCallBySystem(deps, { workspaceId: found.workspaceId }, found.id, "meeting_failed");
    } catch (error) {
      // One call that does not end does not hold the others; the next sweep tries it again.
      deps.logger.warn("call without gateway not ended", {
        callId: toPublicId("call", found.id),
        ...errorFields(error),
      });
    }
  }
}
