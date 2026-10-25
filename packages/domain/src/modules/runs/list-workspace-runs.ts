import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canSeeRuns } from "../policy/index.ts";
import type { RunCursor } from "./runs.repo.ts";
import type { WorkspaceRun } from "./workspace-run.ts";
import { withRequesters } from "./workspace-run.ts";
import { findWorkspaceRuns, sumWorkspaceRuns, type WorkspaceRunFilter } from "./workspace-runs.repo.ts";

/** A page of runs, where the next one starts, and the count and cost of every run that passes the filter. */
export type WorkspaceRunsPage = {
  runs: WorkspaceRun[];
  next: RunCursor | null;
  total: { count: number; costMicroUsd: number };
};

/**
 * The Owner's Runs, in Manage (#22): the workspace's runs, newest first, a page of `limit` at a time, filtered by
 * period, Room, agent, state and, #311, the gate's and the checker's decision, with the total of the period. Only an
 * Owner sees them.
 */
export async function listWorkspaceRuns(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  query: WorkspaceRunFilter & { before?: RunCursor | undefined; limit: number },
): Promise<Result<WorkspaceRunsPage, { code: "forbidden" }>> {
  if (!canSeeRuns(auth)) return err({ code: "forbidden" });
  // One more than the page: whether there is a next one, without a count.
  const rows = await findWorkspaceRuns(deps.db, auth, { ...query, limit: query.limit + 1 });
  const page = rows.slice(0, query.limit);
  const total = await sumWorkspaceRuns(deps.db, auth, query);
  const runs = await withRequesters(deps, auth, page);
  const last = page.at(-1);
  const next = rows.length > query.limit && last ? { createdAt: last.createdAt, id: last.id } : null;
  return ok({ runs, next, total });
}
