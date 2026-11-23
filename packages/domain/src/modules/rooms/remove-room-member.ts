import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canRemoveMember } from "../policy/index.ts";
import type { AgentReturns } from "./agent-knowledge.ts";
import { appendEvent } from "./append-event.ts";
import {
  authorizeInOpenRoom,
  authorizeMemberChange,
  logMemberChange,
  type MemberChangeRefusal,
  type MemberChangeResult,
} from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { countAdmins, findMembership, markMemberRemoved } from "./rooms.repo.ts";

type RemoveRoomMemberError = Extract<
  MemberChangeRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "room_archived"
      | "member_not_found"
      | "last_admin"
      | "event_id_conflict";
  }
>;

/**
 * "Remove from Room" by an admin, or "Leave Room" by the person themself: the participation is marked removed, not
 * deleted (ADR-0024), and `member.removed` records who did it. Once it commits, the person reads nothing more of the Room, and their
 * realtime follow ends on the event's notice (`followRoom` checks membership before every read). The last admin
 * cannot go: another member is promoted first. #1268: the person is taken out of the Room's ongoing call.
 */
export async function removeRoomMember(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "callExits">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string },
  agentReturns?: AgentReturns,
): Promise<MemberChangeResult<RemoveRoomMemberError>> {
  const change = { roomId: input.roomId, userId: input.userId, type: "member.removed" as const };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const name = (await findPeopleNames(deps.db, auth, [input.userId])).get(input.userId);

  let announceReturns: (() => Promise<void>) | undefined;
  const outcome = await appendEvent<RemoveRoomMemberError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "member.removed",
      author: { type: "user", id: auth.userId },
      payload: { userId: input.userId, name: name ?? "" },
    },
    {
      // #711: an archived Room keeps its people until it is restored; leaving it stays open.
      authorize: (input.userId === auth.userId ? authorizeMemberChange : authorizeInOpenRoom)(
        deps,
        auth,
        input.roomId,
        (facts) => canRemoveMember(auth, facts, { userId: input.userId }),
      ),
      change: async (tx) => {
        const target = await findMembership(tx, auth, input.roomId, input.userId);
        if (!target) return err({ code: "member_not_found" });
        // Under the Room's lock: two admins leaving at once cannot both count the other one. A suspended admin is not
        // one of the active admins counted (#304, P8), and may go.
        const activeAdmin = target.role === "admin" && target.status === "active";
        if (activeAdmin && (await countAdmins(tx, auth, input.roomId)) <= 1) {
          return err({ code: "last_admin" });
        }
        await markMemberRemoved(tx, auth, input.roomId, input.userId, deps.clock.now());
        return ok(undefined);
      },
      // #757 (ADR-0082): the person who leaves may be the last one who did not read what a suspended agent knows.
      after: async (tx) => {
        if (agentReturns) {
          const returns = await agentReturns.bringBack(tx, deps, auth, {
            roomIds: [input.roomId],
            author: { type: "user", id: auth.userId },
          });
          announceReturns = () => agentReturns.announce(deps, auth, returns);
        }
      },
    },
  );
  logMemberChange(deps, auth, change, outcome);
  await announceReturns?.();
  // #1268: out of the Room, out of its call too.
  if (outcome.ok) await deps.callExits?.(auth, { userId: input.userId, roomIds: [input.roomId] });
  return outcome;
}
