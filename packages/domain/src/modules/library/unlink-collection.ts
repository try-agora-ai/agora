import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canManageRoomCollections } from "../policy/index.ts";
import { appendEvent, requireRoomAccess } from "../rooms/index.ts";
import { findCollectionRecord } from "./library.repo.ts";
import {
  logRoomCollectionChange,
  type RoomCollectionRefusal,
  type RoomCollectionResult,
} from "./room-collection-change.ts";
import { markRoomCollectionRemoved } from "./room-collections.repo.ts";

type UnlinkCollectionError = Extract<
  RoomCollectionRefusal,
  { code: "room_not_found" | "not_room_admin" | "collection_not_in_room" | "event_id_conflict" }
>;

/**
 * An admin takes a Collection out of the Room (#248): the link is marked removed, not deleted (ADR-0024), and
 * `collection.removed` records who did it, in the same transaction, under the Room's lock.
 */
export async function unlinkCollection(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; collectionId: string },
): Promise<RoomCollectionResult<UnlinkCollectionError>> {
  const change = { roomId: input.roomId, collectionId: input.collectionId, type: "collection.removed" as const };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // A linked Collection is never removed (#248), so its name is there while the link is.
  const name = (await findCollectionRecord(deps.db, auth, input.collectionId))?.name ?? "";

  const outcome = await appendEvent<UnlinkCollectionError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "collection.removed",
      author: { type: "user", id: auth.userId },
      payload: { collectionId: input.collectionId, name },
    },
    {
      // ADR-0030: the permission comes first under the lock, so a resend reaches only an admin of the Room.
      authorize: async (tx) => {
        const room = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!room.ok) return room;
        return canManageRoomCollections(room.value) ? ok(undefined) : err({ code: "not_room_admin" });
      },
      change: async (tx) => {
        const now = deps.clock.now();
        const removed = await markRoomCollectionRemoved(tx, auth, { ...input, now });
        return removed ? ok(undefined) : err({ code: "collection_not_in_room" });
      },
    },
  );
  logRoomCollectionChange(deps, auth, change, outcome);
  return outcome;
}
