import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Result } from "../../platform/result.ts";
import type { RoomEvent } from "../rooms/index.ts";

/** Why linking a Collection to the Room, or unlinking it, was refused. Every one of them leaves the Room as it was. */
export type RoomCollectionRefusal =
  | { code: "room_not_found" }
  | { code: "not_room_admin" }
  | { code: "collection_not_found" }
  | { code: "collection_already_in_room" }
  | { code: "collection_not_in_room" }
  // #754: an agent of the Room brought the same Collection, which stays while it does; the admin's link stays too.
  | { code: "collection_kept_by_agent" }
  // #301: the link would leave these active members of the Room unable to read the Collection.
  | { code: "members_without_access"; userIds: string[] }
  // #439: an archived Room takes no Collection.
  | { code: "room_archived" }
  | { code: "event_id_conflict" };

export type RoomCollectionResult<E extends RoomCollectionRefusal> = Result<{ event: RoomEvent; resent: boolean }, E>;

/**
 * The structured log of each link and unlink of a Collection and of each refusal (#248): Room, Collection, author and
 * the result, with ids only (ADR-0014): the name of the Collection stays out. It is the source of the counter by result.
 */
export function logRoomCollectionChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  change: { roomId: string; collectionId: string; type: "collection.added" | "collection.removed" },
  outcome: RoomCollectionResult<RoomCollectionRefusal>,
): void {
  const fields = {
    roomId: toPublicId("room", change.roomId),
    collectionId: toPublicId("collection", change.collectionId),
    actorId: toPublicId("user", auth.userId),
    change: change.type,
  };
  if (outcome.ok) {
    if (!outcome.value.resent) deps.logger.info("room collection changed", { ...fields, seq: outcome.value.event.seq });
  } else {
    // #301: how many people lack access, never who they are by name.
    const missing =
      outcome.error.code === "members_without_access" ? { missingCount: outcome.error.userIds.length } : {};
    deps.logger.info("room collection change refused", { ...fields, reason: outcome.error.code, ...missing });
  }
}
