import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { listRoomsOfCaller, type RoomView } from "./rooms.repo.ts";

/**
 * The Rooms the person sees in Work: those they are a member of, each with whether a message they have not seen yet
 * mentions them (#17), and whether they are suspended in it (#304), which shows only its name.
 */
export async function listRooms(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Array<RoomView & { mentioned: boolean; suspended: boolean }>> {
  return listRoomsOfCaller(deps.db, auth);
}
