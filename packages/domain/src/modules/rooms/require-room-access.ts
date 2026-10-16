import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canReadRoom } from "../policy/index.ts";
import { findRoomWithMembership, type Membership, type RoomView } from "./rooms.repo.ts";

export type RoomNotFound = { code: "room_not_found" };

/**
 * The one check every Room route goes through: may this person do this in this Room? It asks the `policy`
 * function given, reading the Room by default. A Room of another workspace, one that does not exist and one the
 * person may not act in all read the same, so its existence is not revealed.
 */
export async function requireRoomAccess(
  deps: { db: Db | Tx; logger: Deps["logger"] },
  auth: AuthContext,
  roomId: string,
  can: typeof canReadRoom = canReadRoom,
): Promise<Result<{ room: RoomView; membership: Membership }, RoomNotFound>> {
  const found = await findRoomWithMembership(deps.db, auth, roomId);
  if (!found) return err({ code: "room_not_found" });
  if (!can(auth, found)) {
    // The source of the "access denied for not being a member" counter (ADR-0014: ids only, no Room content).
    deps.logger.info("room access denied", {
      reason: "not_a_member",
      roomId: toPublicId("room", roomId),
      workspaceId: toPublicId("workspace", auth.workspaceId),
      userId: toPublicId("user", auth.userId),
    });
    return err({ code: "room_not_found" });
  }
  return ok(found);
}
