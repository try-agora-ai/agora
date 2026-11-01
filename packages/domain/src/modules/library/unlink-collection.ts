import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canManageRoomCollections } from "../policy/index.ts";
import { appendEvent, incrementPermissionsVersion, requireRoomAccess } from "../rooms/index.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import {
  logRoomCollectionChange,
  type RoomCollectionRefusal,
  type RoomCollectionResult,
} from "./room-collection-change.ts";
import { isCollectionBroughtByAgent, isCollectionLinked, markRoomCollectionRemoved } from "./room-collections.repo.ts";

type UnlinkCollectionError = Extract<
  RoomCollectionRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "room_archived"
      | "collection_not_in_room"
      | "collection_kept_by_agent"
      | "event_id_conflict";
  }
>;

/**
 * An admin takes a Collection out of the Room (#248): the link is marked removed, not deleted (ADR-0024), and
 * `collection.removed` records who did it and the Collection's name, in the same transaction, under the Room's lock
 * and then the Collection's in share mode.
 */
export async function unlinkCollection(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; collectionId: string },
): Promise<RoomCollectionResult<UnlinkCollectionError>> {
  const change = { roomId: input.roomId, collectionId: input.collectionId, type: "collection.removed" as const };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // Filled under the Collection's lock, as in `linkCollection`: a linked Collection is never removed (#248), so its
  // row is there while the link is.
  const payload = { collectionId: input.collectionId, name: "", permissionsVersion: 0 };

  const outcome = await appendEvent<UnlinkCollectionError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "collection.removed",
      author: { type: "user", id: auth.userId },
      payload,
    },
    {
      // ADR-0030: the permission comes first under the lock, so a resend reaches only an admin of the Room.
      authorize: async (tx) => {
        const room = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!room.ok) return room;
        if (!canManageRoomCollections(room.value)) return err({ code: "not_room_admin" });
        // #711: an archived Room keeps its Collections until it is restored.
        return room.value.archived ? err({ code: "room_archived" }) : ok(undefined);
      },
      change: async (tx) => {
        // After the Room's row (ADR-0026, order of locks); a rename in progress finishes first.
        payload.name = (await holdCollectionRecord(tx, auth, input.collectionId))?.name ?? "";
        if (!(await isCollectionLinked(tx, auth, input.roomId, input.collectionId))) {
          return err({ code: "collection_not_in_room" });
        }
        // #754: a Collection an agent keeps in the Room would be said removed while it stays: the agent goes first.
        if (await isCollectionBroughtByAgent(tx, auth, input.roomId, input.collectionId)) {
          return err({ code: "collection_kept_by_agent" });
        }
        await markRoomCollectionRemoved(tx, auth, { ...input, now: deps.clock.now() });
        // #301: narrowing the Room's permissions is a new version too, in the same transaction as its event.
        payload.permissionsVersion = await incrementPermissionsVersion(tx, auth, input.roomId);
        return ok(undefined);
      },
    },
  );
  logRoomCollectionChange(deps, auth, change, outcome);
  return outcome;
}
