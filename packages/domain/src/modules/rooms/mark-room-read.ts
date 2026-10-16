import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { advanceLastReadSeq } from "./rooms.repo.ts";

/**
 * The person saw the Room up to `seq` (#17): opening it, or receiving events with it open and visible. The stored
 * value only grows, so a tab behind another never moves it back, and it clears the "@" of a mention up to there.
 */
export async function markRoomRead(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; seq: number },
): Promise<Result<void, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  await advanceLastReadSeq(deps.db, auth, input.roomId, input.seq);
  return ok(undefined);
}
