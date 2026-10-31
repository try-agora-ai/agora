import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findPeopleNames, holdActiveRole } from "../identity/index.ts";
import { canJoin, canJoinThemself } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import type { EntryAccess } from "./entry-access.ts";
import { logMemberChange, type MemberChangeRefusal, type MemberChangeResult } from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { findMembership, insertMember } from "./rooms.repo.ts";

type JoinRoomError = Extract<
  MemberChangeRefusal,
  { code: "room_not_found" | "not_owner" | "already_a_member" | "event_id_conflict" | "room_archived" }
>;

/**
 * "Join Room" (#21): an Owner who reads a Room without being a member adds themself as a member, without an admin.
 * The membership and the `member.added` event, authored by the Owner, are written in one transaction, under the Room's
 * lock, and the entry goes through `canJoin`, as any other. The role is read in that transaction, holding the
 * workspace row first (ADR-0026, order of locks): a demotion in progress finishes before, and the entry is refused.
 * From then on the Owner is an ordinary member, and their openings of the Room are no longer recorded. #303: the Room's
 * entry requirement asks nothing of an Owner, who reads every Collection by role, without a grant.
 */
export async function joinRoom(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string },
  entry: EntryAccess,
): Promise<MemberChangeResult<JoinRoomError>> {
  const change = { roomId: input.roomId, userId: auth.userId, type: "member.added" as const };
  // Who cannot read the Room learns nothing about it; an Owner reads every Room of the workspace.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const name = (await findPeopleNames(deps.db, auth, [auth.userId])).get(auth.userId);
  let workspaceRole: WorkspaceRole | null = null;

  const outcome = await appendEvent<JoinRoomError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "member.added",
      author: { type: "user", id: auth.userId },
      payload: { userId: auth.userId, name: name ?? "" },
    },
    {
      before: async (tx) => {
        workspaceRole = await holdActiveRole(tx, auth, auth.userId);
      },
      // Under the Room's lock and before a resend is answered (#162): only someone who is Owner now joins.
      authorize: async (tx) => {
        if (!canJoinThemself({ workspaceRole })) return err({ code: "not_owner" });
        // #439: an archived Room takes no one new; read under its lock, as the archive that would race with this.
        const held = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!held.ok) return held;
        return held.value.archived ? err({ code: "room_archived" }) : ok(undefined);
      },
      change: async (tx) => {
        const facts = await entry.hold(tx, auth, { roomId: input.roomId, userId: auth.userId });
        const decision = canJoin(
          {
            workspaceId: workspaceRole === null ? null : auth.workspaceId,
            membership: await findMembership(tx, auth, input.roomId, auth.userId),
            access: facts.person,
          },
          { workspaceId: auth.workspaceId, entryRequirement: facts.required },
        );
        if (!decision.allowed) {
          // The source of the counter of canJoin refusals by reason.
          deps.logger.info("room join refused", {
            roomId: toPublicId("room", input.roomId),
            userId: toPublicId("user", auth.userId),
            reason: decision.reason,
          });
          // An Owner is always of the workspace and reads every Collection (canJoinThemself read the role, held with
          // the workspace's row), so only membership can refuse here.
          if (decision.reason === "missing_access") throw new Error("an Owner lacks a Collection of the Room");
          return err({ code: decision.reason === "not_in_workspace" ? "not_owner" : "already_a_member" });
        }
        const now = deps.clock.now();
        await insertMember(tx, auth, {
          id: uuidv7(now),
          roomId: input.roomId,
          userId: auth.userId,
          role: "member",
          status: "active",
          createdAt: now,
        });
        return ok(undefined);
      },
    },
  );
  logMemberChange(deps, auth, change, outcome);
  // The source of the counter of entries by "Join Room" (#21).
  if (outcome.ok && !outcome.value.resent) {
    deps.logger.info("owner joined room", {
      roomId: toPublicId("room", input.roomId),
      userId: toPublicId("user", auth.userId),
    });
  }
  return outcome;
}
