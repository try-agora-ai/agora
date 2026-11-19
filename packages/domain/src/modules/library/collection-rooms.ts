import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { seesAgent } from "../agents/index.ts";
import { listRoomsSeenByCaller, type RoomView } from "../rooms/index.ts";
import { agentCollections } from "./agent-collections.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { listAgentsKnowing } from "./library.repo.ts";
import { listRoomIdsUsing } from "./room-collections.repo.ts";

/**
 * #429: a Collection's "Used by", the Rooms it is in, for whoever sees the Collection: by name only those the person
 * is an active member of, and how many others, which the person learns only as a number (#17), as an agent's.
 * #758 (ADR-0082): and the active agents whose current version knows it, by name only those the person sees (#945),
 * the others counted, as the Rooms.
 */
export async function listCollectionRooms(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<
  Result<
    { rooms: RoomView[]; otherRooms: number; agents: Array<{ id: string; name: string }>; otherAgents: number },
    { code: "collection_not_found" }
  >
> {
  if (!(await findVisibleCollection(deps.db, auth, collectionId))) return err({ code: "collection_not_found" });
  const rooms = await listRoomsSeenByCaller(deps.db, auth, await listRoomIdsUsing(deps.db, auth, collectionId));
  const agents = [];
  let otherAgents = 0;
  for (const known of await listAgentsKnowing(deps.db, auth, collectionId)) {
    if (await seesAgent(deps.db, agentCollections, auth, { current: { id: known.versionId } })) {
      agents.push({ id: known.id, name: known.name });
    } else otherAgents += 1;
  }
  return ok({
    rooms: rooms.filter((room) => room.visible).map(({ id, name, createdAt }) => ({ id, name, createdAt })),
    otherRooms: rooms.filter((room) => !room.visible).length,
    agents,
    otherAgents,
  });
}
