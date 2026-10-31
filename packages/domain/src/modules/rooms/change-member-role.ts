import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canManageMembers } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import {
  authorizeInOpenRoom,
  logMemberChange,
  type MemberChangeRefusal,
  type MemberChangeResult,
} from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { countAdmins, findMembership, type RoomRole, updateMemberRole } from "./rooms.repo.ts";

type ChangeMemberRoleError = Extract<
  MemberChangeRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "room_archived"
      | "member_not_found"
      | "role_unchanged"
      | "last_admin"
      | "event_id_conflict";
  }
>;

/**
 * An admin makes a member an admin (`member.promoted`) or takes the admin role from an admin, themself included
 * (`member.demoted`). The person stays in the Room either way. The Room never ends without an admin: the count is
 * read under the Room's lock, so two demotions at once cannot both see another admin left.
 */
export async function changeMemberRole(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string; role: RoomRole },
): Promise<MemberChangeResult<ChangeMemberRoleError>> {
  const type = input.role === "admin" ? ("member.promoted" as const) : ("member.demoted" as const);
  const change = { roomId: input.roomId, userId: input.userId, type };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const name = (await findPeopleNames(deps.db, auth, [input.userId])).get(input.userId);

  const outcome = await appendEvent<ChangeMemberRoleError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type,
      author: { type: "user", id: auth.userId },
      payload: { userId: input.userId, name: name ?? "" },
    },
    {
      // #711: an archived Room keeps its roles until it is restored.
      authorize: authorizeInOpenRoom(deps, auth, input.roomId, (facts) => canManageMembers(auth, facts)),
      change: async (tx) => {
        const target = await findMembership(tx, auth, input.roomId, input.userId);
        // #304: the role of a suspended member waits for their return, which gives them back the one they had.
        if (target?.status !== "active") return err({ code: "member_not_found" });
        if (target.role === input.role) return err({ code: "role_unchanged" });
        if (input.role === "member" && (await countAdmins(tx, auth, input.roomId)) <= 1) {
          return err({ code: "last_admin" });
        }
        await updateMemberRole(tx, auth, input.roomId, input.userId, input.role);
        return ok(undefined);
      },
    },
  );
  logMemberChange(deps, auth, change, outcome);
  return outcome;
}
