import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { listRoomCollectionRecords, type RoomCollectionRecord } from "./room-collections.repo.ts";

/**
 * The Collections linked to the Room, by name (#248), for whoever reads the Room, a member without a grant to them
 * included (#2, accepted until the permissions epic). Anyone else gets `room_not_found`.
 */
export async function listRoomCollections(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomCollectionRecord[], RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  return ok(await listRoomCollectionRecords(deps.db, auth, roomId));
}
