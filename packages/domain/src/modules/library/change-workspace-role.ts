import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { ok } from "../../platform/result.ts";
import { setWorkspaceRole } from "../identity/index.ts";
import { listRoomIdsOfPerson } from "../rooms/index.ts";
import { listAgentGroupMembers } from "./governance.repo.ts";
import { announceRoomAccess, applyRoomAccess, lockRooms } from "./room-access.ts";

/**
 * An Owner changes a person's role in the workspace (ADR-0026). #306 (#3, P13, ADR-0054): in the same transaction, an
 * Owner demoted to member or Manager (ADR-0107), who read every Collection by role, is suspended with
 * `member.suspended` in each Room they are active in whose entry requirement their grants do not cover; a person
 * promoted to Owner comes back, with `member.reinstated`, to every Room they were suspended in.
 */
export async function changeWorkspaceRole(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { userId: string; role: WorkspaceRole },
) {
  const changed = await setWorkspaceRole(
    { ...deps, agentGroupMembers: listAgentGroupMembers },
    auth,
    input,
    async (tx) => {
      // ADR-0026, order of locks: the workspace row is already held, then the Rooms, by id; the person's grants are
      // held after them, by `applyRoomAccess`. Every entry to a Room and every grant takes the workspace row first, so
      // the list does not change before the Rooms are locked.
      // ADR-0107: only an Owner reads every Collection by role; a Manager, like a member, reads what they are granted.
      // Stryker disable next-line StringLiteral: the status only narrows the Rooms read again; applyRoomAccess decides each live Room from the person's grants, so reading them all changes nothing.
      const roomIds = await listRoomIdsOfPerson(
        tx,
        auth,
        input.userId,
        input.role === "owner" ? "suspended" : "active",
      );
      await lockRooms(tx, auth, roomIds);
      return applyRoomAccess(tx, deps, auth, {
        userId: input.userId,
        roomIds,
        author: { type: "user", id: auth.userId },
      });
    },
  );
  if (!changed.ok) return changed;
  await announceRoomAccess(deps, auth, changed.value.changed);
  return ok(changed.value.member);
}
