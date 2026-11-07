import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import type { WithAgentSkills } from "./agent-skills.ts";
import type { WithAgentTools } from "./agent-tools.ts";
import { type AgentView, toAgentViews } from "./agent-view.ts";
import { listAgentRecords } from "./agents.repo.ts";

/**
 * Library → Agents: the agents of the workspace the person sees (#16, #945: an Owner every one; a member, those whose
 * knowledge they read). Archived ones come too, for the Archived tab: archiving takes an agent out of use, it does not
 * hide it (ADR-0024 keeps the row).
 */
export async function listAgents(
  deps: Pick<Deps, "db" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
): Promise<{ agents: AgentView[]; canCreate: boolean }> {
  return toAgentViews(deps, auth, await listAgentRecords(deps.db, auth), { onlySeen: true });
}
