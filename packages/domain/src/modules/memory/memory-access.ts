import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { readWorkspaceRoomMemory } from "../identity/index.ts";
import { canConfirmMemory, canSeeRoomMemory } from "../policy/index.ts";
import { isRoomMemoryEnabled, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";

type RoomAccess = Extract<Awaited<ReturnType<typeof requireRoomAccess>>, { ok: true }>["value"];

/** The Room as its memory's policy reads it: the person's place in it, and whether its memory is on (D6). */
export type MemoryAccess = RoomAccess & { memoryEnabled: boolean; roomEnabled: boolean; workspaceEnabled: boolean };

/** Why someone who reads the Room may not change its memory now. */
type MemoryChangeRefusal = { code: "not_a_member" } | { code: "room_archived" } | { code: "memory_off" };

export type MemoryChangeError = RoomNotFound | MemoryChangeRefusal;

/** The Room's memory for someone who reads it (ADR-0110): anyone else, or a Room of another workspace, gets 404. */
export async function readMemoryAccess(
  db: Db | Tx,
  logger: Deps["logger"],
  auth: AuthContext,
  roomId: string,
): Promise<Result<MemoryAccess, RoomNotFound>> {
  const access = await requireRoomAccess({ db, logger }, auth, roomId, canSeeRoomMemory);
  if (!access.ok) return access;
  const roomEnabled = await isRoomMemoryEnabled(db, auth, roomId);
  const workspaceEnabled = await readWorkspaceRoomMemory(db, auth);
  return ok({ ...access.value, roomEnabled, workspaceEnabled, memoryEnabled: roomEnabled && workspaceEnabled });
}

/** The access of a change, under the Room's lock: a reader who may not change it learns why; anyone else, 404. */
export async function changeMemoryAccess(
  tx: Tx,
  logger: Deps["logger"],
  auth: AuthContext,
  roomId: string,
  can: typeof canConfirmMemory = canConfirmMemory,
): Promise<Result<MemoryAccess, MemoryChangeError>> {
  const access = await readMemoryAccess(tx, logger, auth, roomId);
  if (!access.ok || can(auth, access.value)) return access;
  if (access.value.membership?.status !== "active") return err({ code: "not_a_member" });
  return err(access.value.archived ? { code: "room_archived" } : { code: "memory_off" });
}
