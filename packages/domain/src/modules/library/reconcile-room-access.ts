import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { dangerouslyListWorkspaceOwners, holdActiveRole } from "../identity/index.ts";
import { listActiveMemberIds, listRoomIdsOfWorkspace, lockRoom } from "../rooms/index.ts";
import { findRequiredCollectionIds } from "./entry-requirement.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import { announceRoomAccess, applyRoomAccess } from "./room-access.ts";

/**
 * #304 (#3, E4): suspends, in every workspace, each active member of a Room who lacks access to a Collection of its
 * entry requirement: the data the epic 2 left (D14), from before a revoke suspended anyone. It acts in each workspace
 * with the context of its first Owner, but writes `member.suspended` as the system: nobody typed it. One transaction
 * per Room, with the locks of a revoke in the same order (ADR-0026): the workspace's row `FOR SHARE`, the Room's
 * `FOR UPDATE`, then its Collections `FOR SHARE`, by id, so a grant in progress to one of them finishes before the
 * grants are read, or waits. Running it again suspends nobody. How many it suspended.
 */
export async function reconcileRoomAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
): Promise<{ suspended: number }> {
  let suspended = 0;
  for (const owner of await dangerouslyListWorkspaceOwners(deps.db)) {
    const auth: AuthContext = { workspaceId: owner.workspaceId, userId: owner.userId, role: "owner" };
    let inWorkspace = 0;
    for (const roomId of await listRoomIdsOfWorkspace(deps.db, auth)) {
      const applied = await deps.db.transaction(async (tx) => {
        await holdActiveRole(tx, auth, auth.userId);
        if (!(await lockRoom(tx, auth, roomId))) return [];
        for (const collectionId of await findRequiredCollectionIds(tx, auth, roomId)) {
          await holdCollectionRecord(tx, auth, collectionId);
        }
        const changes = [];
        for (const userId of await listActiveMemberIds(tx, auth, roomId)) {
          changes.push(
            ...(await applyRoomAccess(tx, deps, auth, { userId, roomIds: [roomId], author: { type: "system" } })),
          );
        }
        return changes;
      });
      inWorkspace += (await announceRoomAccess(deps, auth, applied)).suspended;
    }
    if (inWorkspace > 0) {
      deps.logger.info("room access reconciled", {
        workspaceId: toPublicId("workspace", auth.workspaceId),
        suspended: inWorkspace,
      });
    }
    suspended += inWorkspace;
  }
  return { suspended };
}
