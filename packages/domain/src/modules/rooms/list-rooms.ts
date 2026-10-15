import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { listRoomsOfCaller, type RoomView } from "./rooms.repo.ts";

/** The Rooms the person sees in Work: only those they are an active member of. */
export async function listRooms(deps: Pick<Deps, "db">, auth: AuthContext): Promise<RoomView[]> {
  return listRoomsOfCaller(deps.db, auth);
}
