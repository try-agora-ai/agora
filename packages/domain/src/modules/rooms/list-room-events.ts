import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import type { RoomEvent } from "./room-event.ts";
import { findLastSeq, listEvents } from "./rooms.repo.ts";

/** A page of the log of the Room, in ascending seq, and the Room's last seq. Only for an active member. */
export async function listRoomEvents(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; after?: number | undefined; before?: number | undefined; limit: number },
): Promise<Result<{ events: RoomEvent[]; lastSeq: number }, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // One snapshot for both reads: the last seq is never behind the events of the page.
  const page = await deps.db.transaction(
    async (tx) => ({
      events: await listEvents(tx, auth, input),
      lastSeq: await findLastSeq(tx, auth, input.roomId),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return ok(page);
}
