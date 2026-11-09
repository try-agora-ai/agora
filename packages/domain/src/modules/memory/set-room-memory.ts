import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canManageRoomMemory } from "../policy/index.ts";
import { lockRoom, setRoomMemoryEnabled } from "../rooms/index.ts";
import { readMemoryAccess } from "./memory-access.ts";

/**
 * D6 (ADR-0110): an admin of the Room turns its memory on or off. Off, nothing is marked nor forgotten and its agents
 * neither read nor propose; the items stay, read-only. Under the Room's lock, as every change of its memory.
 */
export async function setRoomMemory(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; enabled: boolean },
) {
  return deps.db.transaction(async (tx) => {
    if (!(await lockRoom(tx, auth, input.roomId))) return err({ code: "room_not_found" } as const);
    const access = await readMemoryAccess(tx, deps.logger, auth, input.roomId);
    if (!access.ok) return access;
    if (!canManageRoomMemory(auth, access.value))
      return err(access.value.archived ? ({ code: "room_archived" } as const) : ({ code: "not_allowed" } as const));
    await setRoomMemoryEnabled(tx, auth, input.roomId, input.enabled);
    return ok({ enabled: input.enabled });
  });
}
