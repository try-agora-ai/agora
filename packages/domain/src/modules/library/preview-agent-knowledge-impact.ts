import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentRecord } from "../agents/index.ts";
import { findAgentManager } from "../identity/index.ts";
import { canEditAgentKnowledge, canManageAgents } from "../policy/index.ts";
import { listRoomsOfAgent } from "../rooms/index.ts";
import { agentCollections } from "./agent-collections.ts";
import { listAgentCurrentCollectionIds } from "./library.repo.ts";
import { type MissingKnowledgeAccess, missingKnowledgeAccess } from "./missing-knowledge-access.ts";

type Impact = {
  rooms: Array<{
    id: string;
    name: string;
    currentStatus: "active" | "suspended";
    status: "active" | "suspended";
    missingAccess: MissingKnowledgeAccess[];
  }>;
  otherRooms: number;
};
type Refusal = { code: "agent_not_found" } | { code: "agent_archived" } | { code: "collection_not_found" };

/** ADR-0082: the editor reviews proposed knowledge; saving still revalidates it under the writers' locks. */
export async function previewAgentKnowledgeImpact(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { agentId: string; collectionIds: string[] },
): Promise<Result<Impact, Refusal>> {
  return deps.db.transaction(
    async (tx) => {
      const actor = await findAgentManager(tx, auth);
      const agent = await findAgentRecord(tx, auth, input.agentId);
      if (!actor || !agent || !canManageAgents(actor, agent)) return err({ code: "agent_not_found" });
      if (agent.status === "archived") return err({ code: "agent_archived" });
      const current = await listAgentCurrentCollectionIds(tx, auth, input.agentId);
      const requested = [...new Set(input.collectionIds)];
      const facts = await agentCollections.collectionFacts(tx, auth, [...new Set([...current, ...requested])]);
      if (!requested.every((id) => facts.get(id)?.active)) return err({ code: "collection_not_found" });
      if (!canEditAgentKnowledge(actor, agent, [...facts.values()])) return err({ code: "agent_not_found" });
      const collections = [...facts]
        .filter(([id]) => requested.includes(id))
        .map(([id, fact]) => ({ id, name: fact.name }));
      const present = await listRoomsOfAgent(tx, auth, input.agentId);
      const rooms: Impact["rooms"] = [];
      for (const room of present.filter((room) => room.visible)) {
        const missingAccess = await missingKnowledgeAccess(tx, auth, room.id, collections);
        rooms.push({
          id: room.id,
          name: room.name,
          currentStatus: room.suspended ? "suspended" : "active",
          status: missingAccess.length > 0 ? "suspended" : "active",
          missingAccess,
        });
      }
      return ok({ rooms, otherRooms: present.filter((room) => !room.visible).length });
    },
    { isolationLevel: "repeatable read" },
  );
}
