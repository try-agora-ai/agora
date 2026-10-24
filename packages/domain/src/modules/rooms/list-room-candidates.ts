import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listPeople, type Person } from "../identity/index.ts";
import { canManageMembers } from "../policy/index.ts";
import type { EntryAccess, NamedCollection } from "./entry-access.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { listParticipantIds } from "./rooms.repo.ts";

/** A person "Add people" offers, and the Collections of the Room's entry requirement they lack (#303). */
export type RoomCandidate = Person & { missingCollections: NamedCollection[] };

/**
 * "Add people": the people of the workspace who are not in the Room yet, active or suspended, for an admin of it,
 * each with the Collections they lack to enter it (#303); with any, `addRoomMember` refuses them. A member gets
 * `not_room_admin`, since they already see the Room; anyone else gets `room_not_found`.
 */
export async function listRoomCandidates(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
  entry: EntryAccess,
): Promise<Result<RoomCandidate[], RoomNotFound | { code: "not_room_admin" }>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  if (!canManageMembers(auth, access.value)) return err({ code: "not_room_admin" });
  const inRoom = new Set(await listParticipantIds(deps.db, auth, roomId));
  const people = (await listPeople(deps.db, auth)).filter((person) => !inRoom.has(person.id));
  const missing = await entry.missingForEach(
    deps.db,
    auth,
    roomId,
    people.map((person) => person.id),
  );
  return ok(people.map((person) => ({ ...person, missingCollections: missing.get(person.id) ?? [] })));
}
