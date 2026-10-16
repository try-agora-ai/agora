import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Result } from "../../platform/result.ts";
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
  | { code: "last_admin" };

export type MemberChangeResult<E extends MemberChangeRefusal> = Result<{ event: RoomEvent; resent: boolean }, E>;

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
