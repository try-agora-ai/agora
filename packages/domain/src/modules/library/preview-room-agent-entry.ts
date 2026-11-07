import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageRoomAgents, canSeeAgent } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { findGrantedCollectionIdsOfEach } from "./grants.repo.ts";
import { findCollectionStates, findOpenCollectionIds, listAgentCurrentCollectionIds } from "./library.repo.ts";
import { type MissingKnowledgeAccess, missingKnowledgeAccess } from "./missing-knowledge-access.ts";

type PreviewError = RoomNotFound | { code: "not_room_admin" } | { code: "agent_not_found" };

/**
 * #945: before an admin of the Room confirms adding an agent, who among its active members does not read what the agent
 * knows, and so would keep it out (ADR-0082: the entry is then refused). Only an active admin of the Room asks
 * (`canManageRoomAgents`), about an agent they see (`canSeeAgent`); an agent they do not see, or of another workspace,
 * is not found. One snapshot of membership, knowledge and grants; the entry decides again under its locks.
 */
export async function previewRoomAgentEntry(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; agentId: string },
): Promise<Result<{ missingAccess: MissingKnowledgeAccess[] }, PreviewError>> {
  return deps.db.transaction(
    async (tx): Promise<Result<{ missingAccess: MissingKnowledgeAccess[] }, PreviewError>> => {
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
      if (!access.ok) return access;
      if (!canManageRoomAgents(auth, access.value)) return err({ code: "not_room_admin" });
      const agent = (await findAgentSummaries(tx, auth, [input.agentId])).get(input.agentId);
      if (agent?.origin !== "workspace") return err({ code: "agent_not_found" });
      const known = await listAgentCurrentCollectionIds(tx, auth, input.agentId);
      const collections = (await findCollectionStates(tx, auth, known)).filter(
        (collection) => collection.status === "active",
      );
      const ids = collections.map((collection) => collection.id);
      const adder = {
        role: await findActiveRole(tx, auth, auth.userId),
        grantedCollectionIds: (await findGrantedCollectionIdsOfEach(tx, auth, [auth.userId])).get(auth.userId) ?? [],
        openCollectionIds: await findOpenCollectionIds(tx, auth),
      };
      if (!canSeeAgent(adder, ids)) return err({ code: "agent_not_found" });
      return ok({ missingAccess: await missingKnowledgeAccess(tx, auth, input.roomId, collections) });
    },
    { isolationLevel: "repeatable read" },
  );
}
