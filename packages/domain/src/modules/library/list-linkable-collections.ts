import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageRoomCollections, canSeeCollection } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { type CollectionOrigin, listCollectionOrigins } from "./connections.repo.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { type CollectionRecord, listCollectionRecords } from "./library.repo.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

/**
 * "Add a Collection" (#248): the Collections the admin of the Room may link and the Room does not use yet, by name,
 * each with where its items come from and how many it has (#285). A member gets `not_room_admin`, since they already
 * see the Room; anyone else gets `room_not_found`. Whether every active member reads a Collection offered is decided
 * when it is linked (#301), which refuses with who lacks access.
 */
export async function listLinkableCollections(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<Array<CollectionRecord & CollectionOrigin>, RoomNotFound | { code: "not_room_admin" }>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  if (!canManageRoomCollections(access.value)) return err({ code: "not_room_admin" });
  // A member of the Room reads it by their membership, so their role in the workspace is read here.
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role) return err({ code: "room_not_found" });
  const granted = new Set(await findGrantedCollectionIds(deps.db, auth, auth.userId));
  const linked = new Set((await listRoomCollectionRecords(deps.db, auth, roomId)).map((record) => record.collectionId));
  const offered = (await listCollectionRecords(deps.db, auth)).filter(
    (record) =>
      !linked.has(record.id) &&
      canSeeCollection({ role }, { hasActiveGrant: granted.has(record.id), audience: record.audience }),
  );
  const origins = await listCollectionOrigins(
    deps.db,
    auth,
    offered.map((record) => record.id),
  );
  return ok(
    offered.map((record) => ({ ...record, ...(origins.get(record.id) ?? { connectionKinds: [], itemCount: 0 }) })),
  );
}
