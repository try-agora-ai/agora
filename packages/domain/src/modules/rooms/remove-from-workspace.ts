import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RemoveMemberError, removeMember } from "../identity/index.ts";
import { leaveRoomsOfWorkspace } from "./leave-rooms-of-workspace.ts";
import { announceRoomEvent } from "./room-channel.ts";

/**
 * "Remove from workspace": the person leaves the workspace and each of their Rooms in one transaction, every
 * Room keeping an admin (`leaveRoomsOfWorkspace`). The Rooms' events are announced after the commit (ADR-0005).
 */
export async function removeFromWorkspace(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock">,
  auth: AuthContext,
  input: { userId: string },
): Promise<Result<null, RemoveMemberError>> {
  const removed = await removeMember(deps, auth, input, (tx) => leaveRoomsOfWorkspace(tx, deps, auth, input.userId));
  if (!removed.ok) return removed;
  for (const notice of removed.value) await announceRoomEvent(deps, notice);
  return ok(null);
}
