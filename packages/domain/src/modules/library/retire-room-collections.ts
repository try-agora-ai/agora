import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { dangerouslyListWorkspaceOwners, holdActiveRole } from "../identity/index.ts";
import {
  announceRoomEvent,
  appendEventIn,
  incrementPermissionsVersion,
  listRoomIdsOfWorkspace,
  lockRoom,
} from "../rooms/index.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import { listAdminLinks, markAdminLinkRetired } from "./room-collections.repo.ts";

/**
 * #758 (ADR-0082): the system's event id for the removal of one admin's link, derived from the link (version 8, ADR-0040):
 * two runs that reach the same link write one event.
 */
const retiredEventId = (linkId: string) => nameBasedUuid(`collection.retired:${linkId}`);

/**
 * #758 (ADR-0082): removes, in every workspace, each link an admin made before the knowledge moved to the agents, with
 * `collection.removed` written by the system with the reason `knowledge_moved_to_agents`, which the timeline does not
 * show (the founder's decision of 2026-10-31: no customer yet). It acts in each workspace with the context of its first
 * Owner, as `reconcileRoomAccess`, but suspends nobody: a removal only narrows the Room. One transaction per Room, with
 * the locks of a change of its Collections (ADR-0026): the workspace's row `FOR SHARE`, the Room's `FOR UPDATE`, then
 * each Collection `FOR SHARE`, by id. The links are read under the Room's lock, so a second run, or one at the same
 * time, finds none left. The rows are marked removed and kept (ADR-0024), and the events stay: an answer given while a
 * link was there keeps its Collection in the entry requirement (P9). How many links it removed.
 */
export async function retireRoomCollections(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
): Promise<{ removed: number }> {
  let removed = 0;
  for (const owner of await dangerouslyListWorkspaceOwners(deps.db)) {
    const auth: AuthContext = { workspaceId: owner.workspaceId, userId: owner.userId, role: "owner" };
    let inWorkspace = 0;
    for (const roomId of await listRoomIdsOfWorkspace(deps.db, auth)) {
      const seqs = await deps.db.transaction(async (tx) => {
        await holdActiveRole(tx, auth, auth.userId);
        if (!(await lockRoom(tx, auth, roomId))) return [];
        const written: number[] = [];
        for (const link of await listAdminLinks(tx, auth, roomId)) {
          const payload = {
            collectionId: link.collectionId,
            name: "",
            permissionsVersion: 0,
            reason: "knowledge_moved_to_agents" as const,
          };
          const appended = await appendEventIn(
            tx,
            deps,
            auth,
            {
              roomId,
              eventId: retiredEventId(link.id),
              type: "collection.removed",
              author: { type: "system" },
              payload,
            },
            {
              authorize: async () => ok(undefined),
              change: async (held) => {
                payload.name = (await holdCollectionRecord(held, auth, link.collectionId))?.name ?? "";
                await markAdminLinkRetired(held, auth, link.id, deps.clock.now());
                // ADR-0053: narrowing the Room's permissions is a new version, in the same transaction as its event.
                payload.permissionsVersion = await incrementPermissionsVersion(held, auth, roomId);
                return ok(undefined);
              },
            },
          );
          if (appended.ok && !appended.value.resent) written.push(appended.value.event.seq);
        }
        return written;
      });
      // After the commit (ADR-0005): the last seq tells the Room's readers to fetch what came.
      const last = seqs.at(-1);
      if (last !== undefined) await announceRoomEvent(deps, { roomId, seq: last });
      inWorkspace += seqs.length;
    }
    if (inWorkspace > 0) {
      deps.logger.info("room collections retired", {
        workspaceId: toPublicId("workspace", auth.workspaceId),
        removed: inWorkspace,
      });
    }
    removed += inWorkspace;
  }
  return { removed };
}
