import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { listRoomsOfCaller, type RoomView } from "./rooms.repo.ts";

/**
 * The Rooms the person sees in Work: those they are a member of, each with whether a message they have not seen yet
 * mentions them (#17), and whether they are suspended in it (#304), which shows only its name. #439: the active ones,
 * or with `archived` the archived ones, the person's Archived list.
 */
export async function listRooms(
  deps: { db: Db | Tx },
  auth: AuthContext,
  { archived = false }: { archived?: boolean } = {},
): Promise<Array<RoomView & { mentioned: boolean; suspended: boolean }>> {
  return listRoomsOfCaller(deps.db, auth, archived);
}
