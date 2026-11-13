import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { type CallView, readCallView } from "./call-view.ts";
import { findActiveCallOfRoom } from "./calls.repo.ts";

/** #1043: the Room's call in progress, for whoever reads the Room; null when there is none. */
export async function getActiveCall(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<CallView | null, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  const found = await findActiveCallOfRoom(deps.db, auth, roomId);
  return ok(found ? await readCallView(deps.db, auth, found, deps.clock.now()) : null);
}
