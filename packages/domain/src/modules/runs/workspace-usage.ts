import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentRecord, seesAgent, type WithAgentCollections } from "../agents/index.ts";
import { creditUsageOf, runUsageProfile } from "../billing/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canManageBilling, canSeeUsage } from "../policy/index.ts";
import { sumRunsWithoutUsageEvents } from "./pre-usage-runs.repo.ts";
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
 * each day cut at midnight in `timeZone`. Sums and names, never a run's content. #1340: in dollars, so only whoever
 * manages payment sees it (an Owner, #1378); a Manager sees Usage in credits.
 */
export async function getWorkspaceUsage(
  deps: Pick<Deps, "db"> & WithAgentCollections,
  auth: AuthContext,
  query: { from: Date; to: Date; timeZone: string },
): Promise<Result<WorkspaceUsage, { code: "forbidden" }>> {
  // #1340, #1378: money only for whoever manages payment (an Owner); a Manager reads Usage in credits (`getCreditUsage`).
  if (!canManageBilling(auth)) return err({ code: "forbidden" });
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

/** #1348 (ADR-0156): the source Usage gives the Runs from before the usage events, counted by what each spent. */
const ESTIMATED_SOURCE = "run_estimated";

/** The multiplier of the founder's decision (ADR-0145), when the service set none, as the Run Worker's. */
const DEFAULT_MULTIPLIER = 3;

/**
 * #1348 (ADR-0156): the sums of the usage events and of the Runs without any, added by `key`, the ones that spent the
 * most first; `top` of them, or all with `top` null. A Run is in one of the two, never both.
 */
function addUp<Row extends CreditSum>(rows: Row[], more: Row[], key: (row: Row) => string, top: number | null): Row[] {
  const byKey = new Map<string, Row>();
  for (const row of [...rows, ...more]) {
    const seen = byKey.get(key(row));
    byKey.set(
      key(row),
      seen === undefined
        ? row
        : { ...seen, count: seen.count + row.count, millicredits: seen.millicredits + row.millicredits },
    );
  }
  const sorted = [...byKey.values()].sort(
    (a, b) => b.millicredits - a.millicredits || b.count - a.count || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0),
  );
  return top === null ? sorted : sorted.slice(0, top);
}

const add = (a: CreditSum, b: CreditSum): CreditSum => ({
  count: a.count + b.count,
  millicredits: a.millicredits + b.millicredits,
});

/**
 * #1340: Manage → Usage in credits: what the workspace's uses of a period cost in credits (ADR-0151), in all, by day,
 * by the agents and people that spent the most and by source. An Owner or a Manager sees it (ADR-0107), with the same
 * names as Usage gives; what it cost in dollars and the profile of each model only whoever sees billing (an Owner):
 * whoever does not manage billing sees credits, never money. #1348 (ADR-0156): a Run from before the usage events
 * counts by what it spent, at the text multiplier in force, as a use of its own source, `run_estimated`.
 */
export async function getCreditUsage(
  deps: Pick<Deps, "db" | "billing"> & WithAgentCollections,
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
      /** Only for whoever manages payment (`canManageBilling`, #1378). */
      money: { costMicroUsd: number; models: Awaited<ReturnType<typeof runUsageProfile>> } | null;
    },
    { code: "forbidden" }
  >
> {
  if (!canSeeUsage(auth)) return err({ code: "forbidden" });
  const billing = canManageBilling(auth);
  const runs = await sumRunsWithoutUsageEvents(deps.db, auth, {
    ...query,
    multiplier: deps.billing?.multiplier ?? DEFAULT_MULTIPLIER,
  });
  // Without Runs to add, the events' own top is the answer; with them, every agent and person, to add up and cut.
  const top = runs.total.count === 0 ? TOP : null;
  const [events, models] = await Promise.all([
    creditUsageOf(deps, auth, { ...query, top }),
    billing ? runUsageProfile(deps, auth, { since: query.from, until: query.to }) : null,
  ]);
  const [people, agents] = await Promise.all([
    namePeople(
      deps,
      auth,
      addUp(events.people, runs.people, (row) => row.userId, TOP),
    ),
    nameAgents(
      deps,
      auth,
      addUp(events.agents, runs.agents, (row) => row.agentId, TOP),
    ),
  ]);
  // ADR-0156: a source of its own, not a field, so a screen of either side of a deploy reads the answer.
  const estimated = runs.total.count === 0 ? [] : [{ source: ESTIMATED_SOURCE, ...runs.total }];
  return ok({
    total: add(events.total, runs.total),
    days: addUp(events.days, runs.days, (row) => row.day, null).sort((a, b) => (a.day < b.day ? -1 : 1)),
    agents,
    people,
    sources: [...events.sources, ...estimated],
    money: models === null ? null : { costMicroUsd: events.costMicroUsd + runs.costMicroUsd, models },
  });
}
