import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import type { WithAgentSkills } from "./agent-skills.ts";
import type { WithAgentTools } from "./agent-tools.ts";
import { type AgentView, toAgentViews } from "./agent-view.ts";
import { findAgentRecord } from "./agents.repo.ts";

/**
 * The agent card, for a person of the workspace who sees it (#945); an agent of another workspace, or one whose
 * knowledge the person does not read, is not found (#16).
 */
export async function getAgent(
  deps: Pick<Deps, "db" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
  agentId: string,
): Promise<Result<AgentView, { code: "agent_not_found" }>> {
  const record = await findAgentRecord(deps.db, auth, agentId);
  if (record?.origin !== "workspace") return err({ code: "agent_not_found" });
  const [view] = (await toAgentViews(deps, auth, [record], { onlySeen: true })).agents;
  return view ? ok(view) : err({ code: "agent_not_found" });
}
