import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { listPresentRoomAgents, requireRoomAccess } from "../rooms/index.ts";
import { findCollectionStates, listAgentCurrentCollectionIds } from "./library.repo.ts";
import { missingKnowledgeAccess } from "./missing-knowledge-access.ts";

/** The Knowledge panel reads one snapshot of membership, knowledge and grants, without changing the Room. */
export async function listRoomAgentKnowledge(deps: Pick<Deps, "db" | "logger">, auth: AuthContext, roomId: string) {
  return deps.db.transaction(
    async (tx) => {
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, roomId);
      if (!access.ok) return access;
      const present = await listPresentRoomAgents(tx, auth, roomId);
      const suspendedIds = new Set(present.filter((agent) => agent.suspended).map((agent) => agent.agentId));
      const summaries = await findAgentSummaries(
        tx,
        auth,
        present.map((agent) => agent.agentId),
      );
      const agents = [];
      for (const [agentId, agent] of summaries) {
        const suspended = suspendedIds.has(agentId);
        const known = await listAgentCurrentCollectionIds(tx, auth, agentId);
        const collections = (await findCollectionStates(tx, auth, known)).filter(
          (collection) => collection.status === "active",
        );
        agents.push({
          agentId,
          name: agent.name,
          archived: agent.archived,
          status: suspended ? ("suspended" as const) : ("active" as const),
          missingAccess: suspended ? await missingKnowledgeAccess(tx, auth, roomId, collections) : [],
        });
      }
      return ok({ agents });
    },
    { isolationLevel: "repeatable read" },
  );
}
