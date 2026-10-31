import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { listRooms, type RoomView } from "../rooms/index.ts";
import { countPendingApprovals } from "./approvals.repo.ts";
import { findWorkingRoomIds } from "./runs.repo.ts";

type WorkRoom = RoomView & { mentioned: boolean; suspended: boolean; pendingApprovals: number; agentWorking: boolean };

/**
 * #388 (P12, E10 of epic #4): the Rooms the person sees in Work (`listRooms`), each with how many approvals wait for a
 * decision in it, so the list shows "Approval needed" to every active member while one waits. Here, not in `rooms`,
 * because the approvals are this module's, and it reads `rooms`. A Room the person is suspended in counts none:
 * nothing of it reaches them (#304).
 */
export async function listRoomsWithApprovals(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  options: { archived?: boolean } = {},
): Promise<WorkRoom[]> {
  // ADR-0070: participation and activity must describe the same snapshot, including a concurrent suspension.
  return deps.db.transaction(
    async (tx) => {
      const rooms = await listRooms({ db: tx }, auth, options);
      const active = rooms.filter((room) => !room.suspended).map((room) => room.id);
      const pending = await countPendingApprovals(tx, auth, active);
      const working = await findWorkingRoomIds(tx, auth, active);
      return rooms.map((room) => ({
        ...room,
        pendingApprovals: room.suspended ? 0 : (pending.get(room.id) ?? 0),
        agentWorking: working.has(room.id),
      }));
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
