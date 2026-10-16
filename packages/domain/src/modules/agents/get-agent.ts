import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type AgentView, toAgentViews } from "./agent-view.ts";
import { findAgentRecord } from "./agents.repo.ts";

/** The agent card, for any person of the workspace; an agent of another workspace is not found (#16). */
export async function getAgent(
  deps: Pick<Deps, "db" | "modelProviders">,
  auth: AuthContext,
  agentId: string,
): Promise<Result<AgentView, { code: "agent_not_found" }>> {
  const record = await findAgentRecord(deps.db, auth, agentId);
  if (!record) return err({ code: "agent_not_found" });
  const { agents } = await toAgentViews(deps, auth, [record]);
  const [view] = agents;
  if (!view) throw new Error("toAgentViews returned fewer agents than it received");
  return ok(view);
}

/** An agent this request just wrote, as the caller sees it. */
export async function readWrittenAgent(
  deps: Pick<Deps, "db" | "modelProviders">,
  auth: AuthContext,
  agentId: string,
): Promise<AgentView> {
  const result = await getAgent(deps, auth, agentId);
  // It was committed by this request, and agents are never deleted (ADR-0024).
  if (!result.ok) throw new Error("An agent written by this request was not found right after");
  return result.value;
}
