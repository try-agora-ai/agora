import { type CallEndReason, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { nameBasedUuid, uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canEndCall } from "../policy/index.ts";
import { appendEvent, countCallEvents, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { queueRuns } from "../runs/index.ts";
import { callRoomName } from "./call-room.ts";
import { type CallView, readCallView, starterOf } from "./call-view.ts";
import { type CallRecord, findCall, listCallAgents, markCallEnded } from "./calls.repo.ts";

type CallEndDeps = Pick<
  Deps,
  "db" | "redis" | "clock" | "logger" | "calls" | "callMedia" | "meetingGateway" | "runLauncher"
>;

/** #1265: what the first agent of a call with no line says in the Room, in place of a summary. */
const NOTHING_TO_SUMMARIZE = "Nothing to summarize: no one spoke in this call.";

/**
 * #1265: a call with no line gets one line from its first agent saying so, a reply to the `call.ended` as a summary
 * is, instead of a run that could only invent one. Written once per call, by its name-based id.
 */
async function postNothingToSummarize(deps: CallEndDeps, scope: WorkspaceScope, found: CallRecord, endedSeq: number) {
  const [first] = await listCallAgents(deps.db, scope, found.id);
  if (first === undefined) return;
  const posted = await appendEvent(
    deps,
    scope,
    {
      roomId: found.roomId,
      eventId: nameBasedUuid(`call.nothing_to_summarize:${found.id}`),
      type: "message.posted",
      author: { type: "agent", id: first.agentId },
      payload: { text: NOTHING_TO_SUMMARIZE, replyToSeq: endedSeq },
    },
    // A fixed line of the platform's, written for the call's own agent: no person asked for it.
    { authorize: async () => ok(undefined) },
  );
  if (!posted.ok) throw new Error(`The line of a call with nothing to summarize was refused: ${posted.error.code}`);
}

/**
 * #1043 (F7): the first agent of the call writes its summary in the Room, a run whose trigger is the `call.ended` and
 * whose requester is who started the call. #1265: a call with no line of its own has nothing to summarize.
 */
async function requestCallSummary(deps: CallEndDeps, scope: WorkspaceScope, found: CallRecord, endedSeq: number) {
  const counted = await countCallEvents(deps.db, scope, found.roomId, [found.id]);
  if ((counted.get(found.id)?.lines ?? 0) === 0) {
    // The call already ended: a line that fails to be written is logged, and the end goes on.
    try {
      await postNothingToSummarize(deps, scope, found, endedSeq);
    } catch (error) {
      deps.logger.warn("call nothing to summarize not posted", {
        callId: toPublicId("call", found.id),
        ...errorFields(error),
      });
    }
    return;
  }
  const auth = await starterOf(deps.db, scope, found);
  const [first] = await listCallAgents(deps.db, scope, found.id);
  if (auth === null || first === undefined) return;
  try {
    const [queued] = await queueRuns(deps, auth, {
      roomId: found.roomId,
      triggerSeq: endedSeq,
      agentIds: [first.agentId],
    });
    if (queued?.status !== "queued") return;
    await deps.runLauncher.launch({
      runId: queued.runId,
      roomId: found.roomId,
      agentId: first.agentId,
      workspaceId: auth.workspaceId,
      requestedBy: auth.userId,
      role: auth.role,
    });
  } catch (error) {
    deps.logger.warn("call summary not requested", { callId: toPublicId("call", found.id), ...errorFields(error) });
  }
}

/**
 * #1214 (ADR-0138): closes the room of a call, inside the Room or (#1230, ADR-0143) the one an external meeting is
 * carried into. Closing a room that is gone (or never was) is a success, so this is safe to repeat; a failure of the
 * media server throws.
 */
async function closeCallRoom(deps: CallEndDeps, found: CallRecord): Promise<void> {
  if (deps.callMedia === undefined) return;
  await deps.callMedia.closeRoom(callRoomName(found.id));
}

/** The system ends a call with no one to answer: a room that does not close is logged, and closes once empty. */
export async function closeCallRoomOrLog(deps: CallEndDeps, found: CallRecord): Promise<void> {
  try {
    await closeCallRoom(deps, found);
  } catch (error) {
    deps.logger.warn("call room not closed", { callId: toPublicId("call", found.id), ...errorFields(error) });
  }
}

/**
 * #1230 (ADR-0143): takes the meeting gateway out of the external meeting of a call. Leaving a call it does not attend
 * is a success, so this is safe to repeat; a failure of the gateway throws.
 */
async function leaveMeeting(deps: CallEndDeps, found: CallRecord): Promise<void> {
  if (found.platform === "livekit" || deps.meetingGateway === undefined) return;
  await deps.meetingGateway.leave(found.id);
}

/** The system ends a call in a meeting with no one to answer: a gateway that does not leave is logged. */
export async function leaveMeetingOrLog(deps: CallEndDeps, found: CallRecord): Promise<void> {
  try {
    await leaveMeeting(deps, found);
  } catch (error) {
    deps.logger.warn("call meeting not left", { callId: toPublicId("call", found.id), ...errorFields(error) });
  }
}

/** The `call.ended` of a call: one per call, whoever ends it, the system included. */
const endedEventId = (callId: string) => nameBasedUuid(`call.ended:${callId}`);

/**
 * Ends the call once, writes `call.ended` and tells the call's workflow, which asks for the summary of the call.
 * #1214, #1230: an end by the system also closes the call's room and takes the meeting gateway out of an external
 * meeting here, logging what fails; a person's end does both in `endCall`.
 */
async function finishCall(
  deps: CallEndDeps,
  scope: WorkspaceScope,
  found: CallRecord,
  author: { type: "user"; id: string } | { type: "system" },
  reason?: CallEndReason,
): Promise<void> {
  // ADR-0040: a person's event never takes a name-based id; the call's one end is held by `markCallEnded` instead.
  const ended = await appendEvent<{ code: "call_already_ended" }>(
    deps,
    scope,
    {
      roomId: found.roomId,
      eventId: author.type === "user" ? uuidv7(deps.clock.now()) : endedEventId(found.id),
      type: "call.ended",
      author,
      payload: { callId: found.id, ...(reason !== undefined && { reason }) },
    },
    {
      authorize: async () => ok(undefined),
      change: async (tx) =>
        (await markCallEnded(tx, scope, found.id, deps.clock.now()))
          ? ok(undefined)
          : err({ code: "call_already_ended" as const }),
    },
  );
  if (!ended.ok && ended.error.code === "call_already_ended") return;
  if (!ended.ok) throw new Error(`The end of a call was refused: ${ended.error.code}`);
  if (!ended.value.resent) await requestCallSummary(deps, scope, found, ended.value.event.seq);
  deps.logger.info("call ended", {
    callId: toPublicId("call", found.id),
    platform: found.platform,
    by: author.type,
    ...(reason !== undefined && { reason }),
  });
  if (author.type === "system") {
    await closeCallRoomOrLog(deps, found);
    await leaveMeetingOrLog(deps, found);
  }
  const services = deps.calls;
  if (services === undefined) return;
  try {
    await services.sessions?.tellEnded({ callId: found.id, workspaceId: scope.workspaceId });
  } catch (error) {
    deps.logger.warn("call session end not told", { callId: toPublicId("call", found.id), ...errorFields(error) });
  }
}

export async function endCall(
  deps: CallEndDeps,
  auth: AuthContext,
  input: { roomId: string; callId: string },
): Promise<Result<CallView, RoomNotFound | { code: "not_found" } | { code: "forbidden" }>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const found = await findCall(deps.db, auth, input.callId);
  if (!found || found.roomId !== input.roomId) return err({ code: "not_found" });
  if (!canEndCall(auth, { ...access.value, startedBy: found.startedBy })) return err({ code: "forbidden" });
  if (found.state === "active") await finishCall(deps, auth, found, { type: "user", id: auth.userId });
  // #1214: the room is closed on every end, a repeated one too, and a failure fails the request: the person ends the
  // call again, and the room gets another try, instead of staying open behind a call that reads as ended. #1230: the
  // same for the meeting gateway, which must not stay in a meeting whose call ended.
  await leaveMeeting(deps, found);
  await closeCallRoom(deps, found);
  const after = (await findCall(deps.db, auth, input.callId)) ?? found;
  return ok(await readCallView(deps.db, auth, after, deps.clock.now()));
}

/**
 * #1043 (F8): the calendar event was cancelled or moved, or (#1214) the call's room could not open or the media
 * server closed it: the call ends, written by the system. #1243: the meeting gateway could not stay in the call's
 * meeting, and `reason` tells the Room why.
 */
export async function endCallBySystem(
  deps: CallEndDeps,
  scope: WorkspaceScope,
  callId: string,
  reason?: CallEndReason,
): Promise<void> {
  const found = await findCall(deps.db, scope, callId);
  if (found?.state !== "active") return;
  await finishCall(deps, scope, found, { type: "system" }, reason);
}
