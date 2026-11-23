import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { CallMediaError } from "../../ports/call-media.ts";
import type { CallExits } from "../rooms/index.ts";
import { callRoomName } from "./call-room.ts";
import { findActiveCallOfRoom } from "./calls.repo.ts";

/**
 * #1268: the person, no longer an active member of `roomIds`, is taken out of the ongoing call of each, by id only in
 * the logs. It runs after the change committed, so a media server that fails is logged and not thrown: the check of
 * who enters (`receiveCallMediaEvent`) still keeps them from coming back.
 */
export async function takeOutOfCalls(
  deps: Pick<Deps, "db" | "logger" | "callMedia">,
  scope: WorkspaceScope,
  input: { userId: string; roomIds: readonly string[] },
): Promise<void> {
  if (deps.callMedia === undefined) return;
  for (const roomId of new Set(input.roomIds)) {
    const found = await findActiveCallOfRoom(deps.db, scope, roomId);
    if (found !== undefined) await removeFromCall(deps, found.id, input.userId);
  }
}

/** Takes the person out of the call's room; a media server that fails is logged, with ids only, and not thrown. */
export async function removeFromCall(
  deps: Pick<Deps, "logger" | "callMedia">,
  callId: string,
  userId: string,
): Promise<void> {
  const media = deps.callMedia;
  if (media === undefined) return;
  const identity = toPublicId("user", userId);
  const fields = { callId: toPublicId("call", callId), participant: identity };
  try {
    await media.removeParticipant({ room: callRoomName(callId), identity });
    deps.logger.info("call participant removed", fields);
  } catch (error) {
    if (!(error instanceof CallMediaError)) throw error;
    deps.logger.warn("call participant not removed", { ...fields, status: error.status });
  }
}

/** `deps` with `callExits`, so the Rooms' departures take the person out of their calls (#1268). */
export const withCallExits = <T extends Pick<Deps, "db" | "logger" | "callMedia">>(
  deps: T,
): T & { callExits: CallExits } => ({
  ...deps,
  callExits: (scope, input) => takeOutOfCalls(deps, scope, input),
});
