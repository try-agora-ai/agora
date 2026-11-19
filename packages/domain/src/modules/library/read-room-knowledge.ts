import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import type { RoomNotFound } from "../rooms/index.ts";
import { findEntryRequirement } from "./entry-requirement.ts";
import { findCollectionNames } from "./library.repo.ts";
import { listRoomCollectionAgents } from "./room-collections.repo.ts";

export type RoomKnowledge = {
  /** The agents that brought each Collection of the Room now, by Collection: what the panel groups by. */
  brought: Array<{ collectionId: string; agentIds: string[] }>;
  /**
   * The Room's entry requirement (ADR-0053): its Collections now and, by P9, those that left after an agent answered
   * with them. An active member reads every one of them, so they are named.
   */
  required: Array<{ collectionId: string; name: string }>;
};

/**
 * #758 (ADR-0082): what the Room's read-only Knowledge shows beyond its list of Collections, for whoever reads the Room:
 * which agents brought each Collection, and the entry requirement as it is, P9 included. It reads the requirement
 * about the caller, which `canSeeEntryRequirement` lets any reader of the Room do. One snapshot; anyone else gets
 * `room_not_found`.
 */
export async function readRoomKnowledge(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomKnowledge, RoomNotFound>> {
  return deps.db.transaction(
    async (tx) => {
      const requirement = await findEntryRequirement({ db: tx, logger: deps.logger }, auth, {
        roomId,
        userId: auth.userId,
      });
      if (!requirement.ok) return requirement;
      const agents = await listRoomCollectionAgents(tx, auth, roomId);
      const names = await findCollectionNames(tx, auth, requirement.value.required);
      return ok({
        brought: [...agents].map(([collectionId, agentIds]) => ({ collectionId, agentIds })),
        required: requirement.value.required.map((collectionId) => ({
          collectionId,
          name: names.get(collectionId) ?? "",
        })),
      });
    },
    { isolationLevel: "repeatable read" },
  );
}
