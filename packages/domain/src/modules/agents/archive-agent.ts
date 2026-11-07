import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { canManageAgents } from "../policy/index.ts";
import type { WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import { logAgentChange, logAgentRefusal } from "./agent-log.ts";
import type { WithAgentSkills } from "./agent-skills.ts";
import type { WithAgentTools } from "./agent-tools.ts";
import { type AgentView, seesAgent, toAgentView } from "./agent-view.ts";
import {
  type AgentRecord,
  countActiveAgents,
  findWrittenAgentRecord,
  lockAgentRecord,
  setArchived,
} from "./agents.repo.ts";

type ArchiveError = { code: "agent_not_found" } | { code: "forbidden" };

type Outcome =
  | { ok: true; record: AgentRecord; archived: { version: number; activeAgents: number } | "already" }
  | { ok: false; error: ArchiveError };

/**
 * The creator, while still allowed, or an Owner archives the agent (#16). The row stays, marked archived
 * (ADR-0024), and nothing else changes: it stays in the Rooms it is in, and a run already under way ends normally.
 * It stops answering new mentions because #17 and #18 read the status. Archiving an archived agent changes nothing.
 */
export async function archiveAgent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
  agentId: string,
): Promise<Result<AgentView, ArchiveError>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx): Promise<Outcome> => {
    // ADR-0026, order of locks: the workspace row, where the authorization is read, before the agent's row.
    const actor = await deps.agentCreators.hold(tx, auth);
    const agent = await lockAgentRecord(tx, auth, agentId);
    if (agent?.origin !== "workspace") return { ok: false, error: { code: "agent_not_found" } };
    if (!actor || !canManageAgents(actor, agent)) {
      // #945: who neither sees nor manages the agent is answered as for one that does not exist.
      const seen = await seesAgent(tx, deps.agentCollections, auth, agent);
      return { ok: false, error: { code: seen ? "forbidden" : "agent_not_found" } };
    }
    if (agent.status === "archived") return { ok: true, record: agent, archived: "already" };
    await setArchived(tx, auth, agentId, now);
    const record = await findWrittenAgentRecord(tx, auth, agentId);
    const activeAgents = await countActiveAgents(tx, auth);
    return { ok: true, record, archived: { version: agent.current.number, activeAgents } };
  });
  if (!outcome.ok) {
    if (outcome.error.code === "forbidden") logAgentRefusal(deps, auth, "archive", agentId);
    return outcome;
  }
  if (outcome.archived !== "already") logAgentChange(deps, auth, "archive", { agentId, ...outcome.archived });
  return ok(await toAgentView(deps, auth, outcome.record));
}
