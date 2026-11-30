import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { openRoomForReading, type WithConversationTalk } from "./owner-opening.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import type { RoomEvent } from "./room-event.ts";
import { type ReadableCollections, roomEventViews, type ToolAccountLabels } from "./room-event-view.ts";
import { findLastSeq, listEvents } from "./rooms.repo.ts";

/**
 * A page of the log of the Room, in ascending seq, and the Room's last seq. For an active member, and for an Owner,
 * whose opening is recorded (#21).
 */
export async function listRoomEvents(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs"> &
    WithConversationTalk & {
      toolAccountLabels?: ToolAccountLabels;
      readableCollections?: ReadableCollections;
    },
  auth: AuthContext,
  input: { roomId: string; after?: number | undefined; before?: number | undefined; limit: number },
): Promise<Result<{ events: RoomEvent[]; lastSeq: number }, RoomNotFound>> {
  const access = await openRoomForReading(deps, auth, input.roomId);
  if (!access.ok) return access;
  // One snapshot for both reads: the last seq is never behind the events of the page.
  const page = await deps.db.transaction(
    async (tx) => ({
      events: await roomEventViews(
        tx,
        auth,
        input.roomId,
        await listEvents(tx, auth, input),
        deps.toolAccountLabels,
        deps.readableCollections,
      ),
      lastSeq: await findLastSeq(tx, auth, input.roomId),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return ok(page);
}
