import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentRecord, seesAgent, type WithAgentCollections } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canSeeUsage } from "../policy/index.ts";
import {
  sumWorkspaceRuns,
  sumWorkspaceRunsByAgent,
  sumWorkspaceRunsByDay,
  sumWorkspaceRunsByRequester,
} from "./workspace-runs.repo.ts";

/** #949: how many agents and people Usage lists, those that spent the most. */
const TOP = 5;

// Stryker disable next-line StringLiteral: never thrown, as the foreign key of run.requested_by keeps every requester's workspace row (ADR-0024).
const NO_REQUESTER = "A run has no person of the workspace who asked for it";

// Stryker disable next-line StringLiteral: never thrown, as the foreign key of run.agent_id keeps every agent row, which is archived, never deleted (ADR-0024).
const NO_AGENT = "A run has no agent of the workspace";

/** ADR-0107: the name Usage gives an agent the viewer does not see outside the Rooms (ADR-0106). */
const HIDDEN_AGENT = "Hidden agent";

type UsageSum = { count: number; costMicroUsd: number };

/**
 * #949: what the workspace's runs of a period cost (ADR-0038's estimate), in all, by the agents and the people that
 * spent the most, and by day; codes, names and sums only, never anything of the conversation.
 */
export type WorkspaceUsage = {
  total: UsageSum;
  agents: Array<UsageSum & { agentId: string; agentName: string }>;
  people: Array<UsageSum & { userId: string; name: string }>;
  /** Each day of the period with runs, `YYYY-MM-DD` in the person's time zone, oldest first. */
  days: Array<UsageSum & { day: string }>;
};

/**
 * Manage → Usage (#949): the runs asked for from `from` (included) to `to` (not), as the Owner's Runs count them, with
 * each day cut at midnight in `timeZone`. Sums and names, never a run's content: an Owner or a Manager sees it
 * (ADR-0107).
 */
export async function getWorkspaceUsage(
  deps: Pick<Deps, "db"> & WithAgentCollections,
  auth: AuthContext,
  query: { from: Date; to: Date; timeZone: string },
): Promise<Result<WorkspaceUsage, { code: "forbidden" }>> {
  if (!canSeeUsage(auth)) return err({ code: "forbidden" });
  const filter = { from: query.from, to: query.to };
  const [total, agents, requesters, days] = await Promise.all([
    sumWorkspaceRuns(deps.db, auth, filter),
    sumWorkspaceRunsByAgent(deps.db, auth, filter, TOP),
    sumWorkspaceRunsByRequester(deps.db, auth, filter, TOP),
    sumWorkspaceRunsByDay(deps.db, auth, filter, query.timeZone),
  ]);
  const names = await findPeopleNamesEverInWorkspace(
    deps.db,
    auth,
    requesters.map((person) => person.userId),
  );
  const people = requesters.map(({ userId, count, costMicroUsd }) => {
    const name = names.get(userId);
    // run.requested_by points to the person's workspace row, which is kept when they leave (ADR-0024).
    // Stryker disable next-line ConditionalExpression: the foreign key of run.requested_by keeps every requester's workspace row (ADR-0024), so no name is missing.
    // Stryker disable next-line CallExpression: never thrown, as the foreign key of run.requested_by keeps every requester's workspace row (ADR-0024).
    if (name === undefined) throw new Error(NO_REQUESTER);
    return { userId, name, count, costMicroUsd };
  });
  // ADR-0107: a Manager sees Usage, but an agent's name only where ADR-0106 lets them see the agent; an Owner sees all.
  const named = await Promise.all(
    agents.map(async (agent) => {
      const record = await findAgentRecord(deps.db, auth, agent.agentId);
      // Stryker disable next-line ConditionalExpression: the foreign key of run.agent_id keeps every agent row, which is archived, never deleted (ADR-0024).
      // Stryker disable next-line CallExpression: never thrown, as the foreign key of run.agent_id keeps every agent row, which is archived, never deleted (ADR-0024).
      if (record === undefined) throw new Error(NO_AGENT);
      return (await seesAgent(deps.db, deps.agentCollections, auth, record))
        ? agent
        : { ...agent, agentName: HIDDEN_AGENT };
    }),
  );
  return ok({ total, agents: named, people, days });
}
