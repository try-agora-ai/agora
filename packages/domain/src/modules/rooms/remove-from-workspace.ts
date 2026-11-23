import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RemoveMemberError, removeMember } from "../identity/index.ts";
import type { AgentReturns } from "./agent-knowledge.ts";
import { leaveRoomsOfWorkspace } from "./leave-rooms-of-workspace.ts";
import { announceRoomEvent } from "./room-channel.ts";

/**
 * "Remove from workspace": the person leaves the workspace and each of their Rooms in one transaction, every
 * Room keeping an admin (`leaveRoomsOfWorkspace`). The Rooms' events are announced after the commit (ADR-0005).
 */
export async function removeFromWorkspace(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock" | "callExits">,
  auth: AuthContext,
  input: { userId: string },
  agentReturns?: AgentReturns,
): Promise<Result<null, RemoveMemberError>> {
  let announceReturns: (() => Promise<void>) | undefined;
  const removed = await removeMember(deps, auth, input, async (tx) => {
    const notices = await leaveRoomsOfWorkspace(tx, deps, auth, input.userId);
    // #757 (ADR-0082): every Room they left, already locked, in one call; so the Collections come after all of them.
    if (agentReturns) {
      const roomIds = [...new Set(notices.map((notice) => notice.roomId))];
      const returns = await agentReturns.bringBack(tx, deps, auth, {
        roomIds,
        author: { type: "user", id: auth.userId },
      });
      announceReturns = () => agentReturns.announce(deps, auth, returns);
    }
    return notices;
  });
  if (!removed.ok) return removed;
  for (const notice of removed.value) await announceRoomEvent(deps, notice);
  await announceReturns?.();
  // #1268: out of their Rooms, out of their calls too.
  await deps.callExits?.(auth, { userId: input.userId, roomIds: removed.value.map((notice) => notice.roomId) });
  return ok(null);
}
