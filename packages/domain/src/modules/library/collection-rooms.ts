import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listRoomsSeenByCaller, type RoomView } from "../rooms/index.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { listRoomIdsUsing } from "./room-collections.repo.ts";

/**
 * #429: a Collection's "Used by", the Rooms it is in, for whoever sees the Collection: by name only those the person
 * is an active member of, and how many others, which the person learns only as a number (#17), as an agent's.
 * ADR-0082 moves the knowledge to the agents; the agents that hold the Collection join this list with them (K3).
 */
export async function listCollectionRooms(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<{ rooms: RoomView[]; otherRooms: number }, { code: "collection_not_found" }>> {
  if (!(await findVisibleCollection(deps.db, auth, collectionId))) return err({ code: "collection_not_found" });
  const rooms = await listRoomsSeenByCaller(deps.db, auth, await listRoomIdsUsing(deps.db, auth, collectionId));
  return ok({
    rooms: rooms.filter((room) => room.visible).map(({ id, name, createdAt }) => ({ id, name, createdAt })),
    otherRooms: rooms.filter((room) => !room.visible).length,
  });
}
