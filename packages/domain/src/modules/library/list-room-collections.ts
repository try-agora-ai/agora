import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { type CollectionOrigin, listCollectionOrigins } from "./connections.repo.ts";
import {
  listRoomCollectionAgents,
  listRoomCollectionRecords,
  type RoomCollectionRecord,
} from "./room-collections.repo.ts";

/**
 * The Collections linked to the Room, by name (#248), for whoever reads the Room, a member without a grant to them
 * included (#2, accepted until the permissions epic), each with where its items come from (#285). Anyone else gets
 * `room_not_found`. #758 (ADR-0082): each with the agents that brought it, by which the Knowledge panel groups them.
 */
export async function listRoomCollections(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<
  Result<Array<RoomCollectionRecord & Pick<CollectionOrigin, "connectionKinds"> & { agentIds: string[] }>, RoomNotFound>
> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  const records = await listRoomCollectionRecords(deps.db, auth, roomId);
  const agents = await listRoomCollectionAgents(deps.db, auth, roomId);
  const origins = await listCollectionOrigins(
    deps.db,
    auth,
    records.map((record) => record.collectionId),
  );
  return ok(
    records.map((record) => ({
      ...record,
      connectionKinds: origins.get(record.collectionId)?.connectionKinds ?? [],
      agentIds: agents.get(record.collectionId) ?? [],
    })),
  );
}
