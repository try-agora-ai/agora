import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canReadRoom, canSeeRoom, type RoomKind } from "../policy/index.ts";
import { findRoomWithMembership, type Membership, type RoomView } from "./rooms.repo.ts";

export type RoomNotFound = { code: "room_not_found" };

/**
 * The Room and the person's place in it. `membership` is `null` for an Owner who reads it without being a member
 * (#21). `workspaceRole` is their role in the workspace as read now, `null` when they left it; it is read only for
 * someone outside the Room, since a member reads by their membership, and is `null` for a member. `lastSeq`: the
 * Room's, read with the membership (#365).
 */
export type RoomAccess = {
  room: RoomView;
  membership: Membership | null;
  workspaceRole: WorkspaceRole | null;
  lastSeq: number;
  /** #439: the Room is archived, read-only; every write of it refuses with `room_archived`. */
  archived: boolean;
  /** The workspace's default Room, the General (#115), which is never archived. */
  isDefault: boolean;
  /**
   * ADR-0086, ADR-0135: a Room, a personal conversation, which exists only for its owner, or a direct message, which
   * exists only for its two people.
   */
  kind: RoomKind;
  /** ADR-0169: the catalog agent a personal conversation was opened with; absent with Metis and in any other kind. */
  conversationAgentId?: string;
};

/**
 * The one check every Room route goes through: may this person do this in this Room? It asks the `policy`
 * function given, reading the Room by default. A Room of another workspace, one that does not exist and one the
 * person may not act in all read the same, so its existence is not revealed.
 */
export async function requireRoomAccess(
  deps: { db: Db | Tx; logger: Deps["logger"] },
  auth: AuthContext,
  roomId: string,
  can: (actor: AuthContext, facts: RoomAccess) => boolean = canReadRoom,
): Promise<Result<RoomAccess, RoomNotFound>> {
  const found = await findRoomWithMembership(deps.db, auth, roomId);
  if (!found) return err({ code: "room_not_found" });
  // Only someone outside the Room needs the role; a member's follow keeps reading only the Room's tables.
  const workspaceRole = found.membership === null ? await findActiveRole(deps.db, auth, auth.userId) : null;
  return decideRoomAccess(deps.logger, auth, roomId, { ...found, workspaceRole }, can);
}

/**
 * The decision of `requireRoomAccess` on facts already read, for a reader that reads them for several people at once
 * (#517): each person is decided by `can` on their own facts.
 */
export function decideRoomAccess(
  logger: Deps["logger"],
  auth: AuthContext,
  roomId: string,
  facts: RoomAccess,
  can: (actor: AuthContext, facts: RoomAccess) => boolean = canReadRoom,
): Result<RoomAccess, RoomNotFound> {
  // ADR-0086, ADR-0135: a personal conversation or a direct message is not there for anyone but its own people,
  // whatever `can` says: an Owner of the workspace, who reads every Room, does not read it.
  if (!canSeeRoom(auth, facts) || !can(auth, facts)) {
    // The source of the "access denied for not being a member" counter (ADR-0014: ids only, no Room content).
    logger.info("room access denied", {
      reason: "not_a_member",
      roomId: toPublicId("room", roomId),
      workspaceId: toPublicId("workspace", auth.workspaceId),
      userId: toPublicId("user", auth.userId),
    });
    return err({ code: "room_not_found" });
  }
  return ok(facts);
}
