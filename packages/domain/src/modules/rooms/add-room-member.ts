import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canJoin, canManageMembers } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import { logMemberChange, type MemberChangeRefusal, type MemberChangeResult } from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { findMembership, insertMember } from "./rooms.repo.ts";

type AddRoomMemberError = Extract<
  MemberChangeRefusal,
  { code: "room_not_found" | "not_room_admin" | "person_not_found" | "already_a_member" }
>;

/**
 * An admin of the Room adds a person of the workspace as a member. The entry goes through `canJoin`, and the
 * membership and the `member.added` event are written in one transaction, under the Room's lock.
 */
export async function addRoomMember(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string },
): Promise<MemberChangeResult<AddRoomMemberError>> {
  const change = { roomId: input.roomId, userId: input.userId, type: "member.added" as const };
  // A person outside the Room learns nothing about it, not even that it exists.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // Only a person of the caller's workspace has a name here; anyone else reaches canJoin as from no workspace.
  const name = (await findPeopleNames(deps.db, auth, [input.userId])).get(input.userId);

  const outcome = await appendEvent<AddRoomMemberError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "member.added",
      author: { type: "user", id: auth.userId },
      payload: { userId: input.userId, name: name ?? "" },
    },
    async (tx) => {
      const actor = await findMembership(tx, auth, input.roomId, auth.userId);
      if (!canManageMembers(auth, { membership: actor })) return err({ code: "not_room_admin" });
      const decision = canJoin(
        {
          workspaceId: name === undefined ? null : auth.workspaceId,
          membership: await findMembership(tx, auth, input.roomId, input.userId),
        },
        { workspaceId: auth.workspaceId },
      );
      if (!decision.allowed) {
        // The source of the counter of canJoin refusals by reason.
        deps.logger.info("room join refused", {
          roomId: toPublicId("room", input.roomId),
          userId: toPublicId("user", input.userId),
          reason: decision.reason,
        });
        return err({ code: decision.reason === "not_in_workspace" ? "person_not_found" : "already_a_member" });
      }
      const now = deps.clock.now();
      await insertMember(tx, auth, {
        id: uuidv7(now),
        roomId: input.roomId,
        userId: input.userId,
        role: "member",
        status: "active",
        createdAt: now,
      });
      return ok(undefined);
    },
  );
  logMemberChange(deps, auth, change, outcome);
  return outcome;
}
