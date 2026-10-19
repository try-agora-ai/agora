import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canLinkCollection, canManageRoomCollections } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { type CollectionRecord, listCollectionRecords } from "./library.repo.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

/**
 * "Add a Collection" (#248): the Collections the admin of the Room may link and the Room does not use yet, by name. A
 * member gets `not_room_admin`, since they already see the Room; anyone else gets `room_not_found`.
 */
export async function listLinkableCollections(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<CollectionRecord[], RoomNotFound | { code: "not_room_admin" }>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  if (!canManageRoomCollections(access.value)) return err({ code: "not_room_admin" });
  // A member of the Room reads it by their membership, so their role in the workspace is read here.
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role) return err({ code: "room_not_found" });
  const granted = new Set(await findGrantedCollectionIds(deps.db, auth, auth.userId));
  const linked = new Set((await listRoomCollectionRecords(deps.db, auth, roomId)).map((record) => record.collectionId));
  const person = { role, membership: access.value.membership };
  return ok(
    (await listCollectionRecords(deps.db, auth)).filter(
      (record) =>
        !linked.has(record.id) && canLinkCollection(person, { hasActiveGrant: granted.has(record.id) }).allowed,
    ),
  );
}
