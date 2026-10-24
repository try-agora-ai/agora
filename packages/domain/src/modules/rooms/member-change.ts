import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { RoomAccessFacts } from "../policy/index.ts";
import type { EventIdConflict } from "./append-event.ts";
import type { NamedCollection } from "./entry-access.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import type { MemberChangeType, RoomEvent } from "./room-event.ts";

/** Why a change of members was refused. Every one of them leaves the Room as it was. */
export type MemberChangeRefusal =
  | { code: "room_not_found" }
  | { code: "not_room_admin" }
  | { code: "not_owner" }
  | { code: "person_not_found" }
  | { code: "member_not_found" }
  | { code: "already_a_member" }
  | { code: "role_unchanged" }
  | { code: "last_admin" }
  // #303: the person does not read these Collections of the Room's entry requirement.
  | { code: "missing_access"; collections: NamedCollection[] }
  | EventIdConflict;

export type MemberChangeResult<E extends MemberChangeRefusal> = Result<{ event: RoomEvent; resent: boolean }, E>;

/**
 * The permission of a change of members, read under the Room's lock and before a resent `eventId` is looked up
 * (#162): a person outside the Room gets `room_not_found`, a member who may not make the change `not_room_admin`.
 */
export function authorizeMemberChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  roomId: string,
  may: (facts: RoomAccessFacts) => boolean,
): (tx: Tx) => Promise<Result<void, RoomNotFound | { code: "not_room_admin" }>> {
  return async (tx) => {
    const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, roomId);
    if (!access.ok) return access;
    return may(access.value) ? ok(undefined) : err({ code: "not_room_admin" });
  };
}

/**
 * The structured log of each change of members and of each refusal (#14): Room, author, target and the reason,
 * with ids only (ADR-0014). It is the source of the audit trail on top of the log of the Room, and of the counter
 * of refusals by reason.
 */
export function logMemberChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  change: { roomId: string; userId: string; type: MemberChangeType },
  outcome: MemberChangeResult<MemberChangeRefusal>,
): void {
  const fields = {
    roomId: toPublicId("room", change.roomId),
    actorId: toPublicId("user", auth.userId),
    targetId: toPublicId("user", change.userId),
    change: change.type,
  };
  if (outcome.ok) deps.logger.info("room member changed", { ...fields, seq: outcome.value.event.seq });
  else deps.logger.info("room member change refused", { ...fields, reason: outcome.error.code });
}
