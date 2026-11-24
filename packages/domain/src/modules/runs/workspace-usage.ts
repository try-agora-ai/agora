import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentRecord, seesAgent, type WithAgentCollections } from "../agents/index.ts";
import { creditUsageOf, runUsageProfile } from "../billing/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canSeeBilling, canSeeUsage } from "../policy/index.ts";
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
 * each day cut at midnight in `timeZone`. Sums and names, never a run's content. #1340: in dollars, so only an Owner
 * sees it; a Manager sees Usage in credits.
 */
export async function getWorkspaceUsage(
  deps: Pick<Deps, "db"> & WithAgentCollections,
  auth: AuthContext,
  query: { from: Date; to: Date; timeZone: string },
): Promise<Result<WorkspaceUsage, { code: "forbidden" }>> {
  // #1340: money only for whoever sees billing (an Owner); a Manager reads Usage in credits (`getCreditUsage`).
  if (!canSeeBilling(auth)) return err({ code: "forbidden" });
  const filter = { from: query.from, to: query.to };
  const [total, agents, requesters, days] = await Promise.all([
    sumWorkspaceRuns(deps.db, auth, filter),
    sumWorkspaceRunsByAgent(deps.db, auth, filter, TOP),
    sumWorkspaceRunsByRequester(deps.db, auth, filter, TOP),
    sumWorkspaceRunsByDay(deps.db, auth, filter, query.timeZone),
  ]);
  const [people, named] = await Promise.all([namePeople(deps, auth, requesters), nameAgents(deps, auth, agents)]);
  return ok({ total, agents: named, people, days });
}

/** Each person with their name in the workspace, kept after they left. */
async function namePeople<Row extends { userId: string }>(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  rows: Row[],
): Promise<Array<Row & { name: string }>> {
  const names = await findPeopleNamesEverInWorkspace(
    deps.db,
    auth,
    rows.map((person) => person.userId),
  );
  return rows.map((row) => {
    const name = names.get(row.userId);
    // run.requested_by and usage_event.requested_by point to the person's workspace row, which is kept when they leave (ADR-0024).
    // Stryker disable next-line ConditionalExpression: the foreign key of the requester keeps every requester's workspace row (ADR-0024), so no name is missing.
    // Stryker disable next-line CallExpression: never thrown, as the foreign key of the requester keeps every requester's workspace row (ADR-0024).
    if (name === undefined) throw new Error(NO_REQUESTER);
    return { ...row, name };
  });
}

/** ADR-0107: a Manager sees Usage, but an agent's name only where ADR-0106 lets them see the agent; an Owner sees all. */
async function nameAgents<Row extends { agentId: string }>(
  deps: Pick<Deps, "db"> & WithAgentCollections,
  auth: AuthContext,
  rows: Row[],
): Promise<Array<Row & { agentName: string }>> {
  return Promise.all(
    rows.map(async (row) => {
      const record = await findAgentRecord(deps.db, auth, row.agentId);
      // Stryker disable next-line ConditionalExpression: the foreign key of the agent keeps every agent row, which is archived, never deleted (ADR-0024).
      // Stryker disable next-line CallExpression: never thrown, as the foreign key of the agent keeps every agent row, which is archived, never deleted (ADR-0024).
      if (record === undefined) throw new Error(NO_AGENT);
      const seen = await seesAgent(deps.db, deps.agentCollections, auth, record);
      return { ...row, agentName: seen ? record.name : HIDDEN_AGENT };
    }),
  );
}

type CreditSum = { count: number; millicredits: number };

/**
 * #1340: Manage → Usage in credits: what the workspace's uses of a period cost in credits (ADR-0151), in all, by day,
 * by the agents and people that spent the most and by source. An Owner or a Manager sees it (ADR-0107), with the same
 * names as Usage gives; what it cost in dollars and the profile of each model only whoever sees billing (an Owner):
 * whoever does not manage billing sees credits, never money.
 */
export async function getCreditUsage(
  deps: Pick<Deps, "db"> & WithAgentCollections,
  auth: AuthContext,
  query: { from: Date; to: Date; timeZone: string },
): Promise<
  Result<
    {
      total: CreditSum;
      days: Array<CreditSum & { day: string }>;
      agents: Array<CreditSum & { agentId: string; agentName: string }>;
      people: Array<CreditSum & { userId: string; name: string }>;
      sources: Array<CreditSum & { source: string }>;
      /** Only for whoever sees billing. */
      money: { costMicroUsd: number; models: Awaited<ReturnType<typeof runUsageProfile>> } | null;
    },
    { code: "forbidden" }
  >
> {
  if (!canSeeUsage(auth)) return err({ code: "forbidden" });
  const billing = canSeeBilling(auth);
  const [usage, models] = await Promise.all([
    creditUsageOf(deps, auth, { ...query, top: TOP }),
    billing ? runUsageProfile(deps, auth, { since: query.from, until: query.to }) : null,
  ]);
  const [people, agents] = await Promise.all([
    namePeople(deps, auth, usage.people),
    nameAgents(deps, auth, usage.agents),
  ]);
  return ok({
    total: usage.total,
    days: usage.days,
    agents,
    people,
    sources: usage.sources,
    money: models === null ? null : { costMicroUsd: usage.costMicroUsd, models },
  });
}
