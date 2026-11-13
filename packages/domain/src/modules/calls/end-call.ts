import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canEndCall } from "../policy/index.ts";
import { appendEvent, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { type CallView, readCallView } from "./call-view.ts";
import { type CallRecord, findCall, listCallAgents, markCallEnded } from "./calls.repo.ts";

/** The `call.ended` of a call: one per call, whoever ends it, the system included. */
const endedEventId = (callId: string) => nameBasedUuid(`call.ended:${callId}`);

/**
 * Ends the call once, writes `call.ended`, takes every bot out of the meeting and tells the call's workflow, which
 * asks for the summary of the call. A bot that does not leave is logged; the call is ended anyway.
 */
async function finishCall(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  scope: WorkspaceScope,
  found: CallRecord,
  author: { type: "user"; id: string } | { type: "system" },
): Promise<void> {
  const ended = await appendEvent(
    deps,
    scope,
    {
      roomId: found.roomId,
      eventId: endedEventId(found.id),
      type: "call.ended",
      author,
      payload: { callId: found.id },
    },
    {
      authorize: async () => ok(undefined),
      change: async (tx) => {
        await markCallEnded(tx, scope, found.id, deps.clock.now());
        return ok(undefined);
      },
    },
  );
  if (!ended.ok) throw new Error(`The end of a call was refused: ${ended.error.code}`);
  const services = deps.calls;
  if (services === undefined) return;
  for (const one of await listCallAgents(deps.db, scope, found.id)) {
    if (one.botRef === null || one.state === "left" || one.state === "failed") continue;
    try {
      await services.meetingBot.leave(one.botRef);
    } catch (error) {
      deps.logger.warn("call bot leave failed", { callId: toPublicId("call", found.id), ...errorFields(error) });
    }
  }
  try {
    await services.sessions?.tellEnded({ callId: found.id, workspaceId: scope.workspaceId });
  } catch (error) {
    deps.logger.warn("call session end not told", { callId: toPublicId("call", found.id), ...errorFields(error) });
  }
}

export async function endCall(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  auth: AuthContext,
  input: { roomId: string; callId: string },
): Promise<Result<CallView, RoomNotFound | { code: "not_found" } | { code: "forbidden" }>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const found = await findCall(deps.db, auth, input.callId);
  if (!found || found.roomId !== input.roomId) return err({ code: "not_found" });
  if (!canEndCall(auth, { ...access.value, startedBy: found.startedBy })) return err({ code: "forbidden" });
  if (found.state === "active") await finishCall(deps, auth, found, { type: "user", id: auth.userId });
  const after = (await findCall(deps.db, auth, input.callId)) ?? found;
  return ok(await readCallView(deps.db, auth, after, deps.clock.now()));
}

/** #1043: every bot of the call left the meeting (the meeting ended, or they were removed): the call ends by itself. */
export async function endCallWhenEveryBotLeft(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  scope: WorkspaceScope,
  callId: string,
): Promise<void> {
  const found = await findCall(deps.db, scope, callId);
  if (found?.state !== "active") return;
  const agents = await listCallAgents(deps.db, scope, callId);
  if (agents.some((one) => one.state !== "left" && one.state !== "failed")) return;
  await finishCall(deps, scope, found, { type: "system" });
}
