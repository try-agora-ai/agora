import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentSkills } from "./agent-skills.ts";
import type { WithAgentTools } from "./agent-tools.ts";
import { type AgentView, toAgentView } from "./agent-view.ts";
import { findAgentRecord } from "./agents.repo.ts";

/** The agent card, for any person of the workspace; an agent of another workspace is not found (#16). */
export async function getAgent(
  deps: Pick<Deps, "db" | "modelProviders"> & WithAgentTools & WithAgentSkills & WithAgentCollections,
  auth: AuthContext,
  agentId: string,
): Promise<Result<AgentView, { code: "agent_not_found" }>> {
  const record = await findAgentRecord(deps.db, auth, agentId);
  if (record?.origin !== "workspace") return err({ code: "agent_not_found" });
  return ok(await toAgentView(deps, auth, record));
}
