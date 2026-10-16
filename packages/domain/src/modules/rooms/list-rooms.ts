import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { listRoomsOfCaller, type RoomView } from "./rooms.repo.ts";

/**
 * The Rooms the person sees in Work: only those they are an active member of, each with whether a message they have
 * not seen yet mentions them (#17).
 */
export async function listRooms(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Array<RoomView & { mentioned: boolean }>> {
  return listRoomsOfCaller(deps.db, auth);
}
