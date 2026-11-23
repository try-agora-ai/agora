import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { type CallView, readCallView } from "./call-view.ts";
import { findActiveCallOfRoom } from "./calls.repo.ts";

/**
 * #1043: the Room's call in progress, for whoever reads the Room; null when there is none. #1244 (ADR-0143): a call in
 * an external meeting carries where the meeting gateway is in it, asked of the gateway now; a gateway that does not
 * answer leaves it null, and the reading still answers.
 */
export async function getActiveCall(
  deps: Pick<Deps, "db" | "clock" | "logger" | "meetingGateway">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<CallView | null, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  const found = await findActiveCallOfRoom(deps.db, auth, roomId);
  if (!found) return ok(null);
  const view = await readCallView(deps.db, auth, found, deps.clock.now());
  if (found.platform === "livekit" || deps.meetingGateway === undefined) return ok(view);
  try {
    return ok({ ...view, meetingState: await deps.meetingGateway.state(found.id) });
  } catch (error) {
    deps.logger.warn("meeting state not read", { callId: toPublicId("call", found.id), ...errorFields(error) });
    return ok(view);
  }
}
