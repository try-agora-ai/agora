import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listPeople, type Person } from "../identity/index.ts";
import { canManageMembers } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { listMembers } from "./rooms.repo.ts";

/**
 * "Add people": the people of the workspace who are not in the Room yet, for an admin of it. A member gets
 * `not_room_admin`, since they already see the Room; anyone else gets `room_not_found`.
 */
export async function listRoomCandidates(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<Person[], RoomNotFound | { code: "not_room_admin" }>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  if (!canManageMembers(auth, access.value)) return err({ code: "not_room_admin" });
  const members = new Set((await listMembers(deps.db, auth, roomId)).map((member) => member.userId));
  return ok((await listPeople(deps.db, auth)).filter((person) => !members.has(person.id)));
}
