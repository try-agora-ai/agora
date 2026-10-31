import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findPeopleNames, holdActiveMembership } from "../identity/index.ts";
import { canJoin, canManageMembers } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import type { EntryAccess } from "./entry-access.ts";
import {
  authorizeInOpenRoom,
  logMemberChange,
  type MemberChangeRefusal,
  type MemberChangeResult,
} from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { findMembership, insertMember } from "./rooms.repo.ts";

type AddRoomMemberError = Extract<
  MemberChangeRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "person_not_found"
      | "already_a_member"
      | "missing_access"
      | "room_archived"
      | "event_id_conflict";
  }
>;

/**
 * An admin of the Room adds a person of the workspace as a member. The entry goes through `canJoin`, and the
 * membership and the `member.added` event are written in one transaction, under the Room's lock. That the person
 * is in the workspace is read in that transaction too, holding the workspace row first (ADR-0026, order of
 * locks): a removal of the person either finishes before, and the addition is refused, or waits for it, and then
 * finds the new Room in their list. #303: so are the Room's entry requirement and the person's grants, held until
 * the end: a person who lacks a Collection of it is refused with `missing_access`, and nothing is written.
 */
export async function addRoomMember(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; userId: string },
  entry: EntryAccess,
): Promise<MemberChangeResult<AddRoomMemberError>> {
  const change = { roomId: input.roomId, userId: input.userId, type: "member.added" as const };
  // A person outside the Room learns nothing about it, not even that it exists.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // Only a person of the caller's workspace has a name here, for the event; whether they still are when the
  // membership is written is read again below, in the transaction.
  const name = (await findPeopleNames(deps.db, auth, [input.userId])).get(input.userId);
  let inWorkspace = false;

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
    {
      before: async (tx) => {
        inWorkspace = await holdActiveMembership(tx, auth, input.userId);
      },
      authorize: authorizeInOpenRoom(deps, auth, input.roomId, (facts) => canManageMembers(auth, facts)),
      change: async (tx) => {
        const facts = await entry.hold(tx, auth, { roomId: input.roomId, userId: input.userId });
        const decision = canJoin(
          {
            // Anyone else reaches canJoin as from no workspace.
            workspaceId: name !== undefined && inWorkspace ? auth.workspaceId : null,
            membership: await findMembership(tx, auth, input.roomId, input.userId),
            access: facts.person,
          },
          { workspaceId: auth.workspaceId, entryRequirement: facts.required },
        );
        if (!decision.allowed) {
          // The source of the counter of canJoin refusals by reason.
          deps.logger.info("room join refused", {
            roomId: toPublicId("room", input.roomId),
            userId: toPublicId("user", input.userId),
            reason: decision.reason,
          });
          if (decision.reason === "missing_access") {
            return err({ code: "missing_access", collections: await entry.name(tx, auth, decision.collectionIds) });
          }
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
    },
  );
  logMemberChange(deps, auth, change, outcome);
  return outcome;
}
