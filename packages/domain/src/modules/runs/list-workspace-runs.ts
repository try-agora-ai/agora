import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canSeeRuns } from "../policy/index.ts";
import type { RunCursor } from "./runs.repo.ts";
import {
  findWorkspaceRuns,
  sumWorkspaceRuns,
  type WorkspaceRunFilter,
  type WorkspaceRunRow,
} from "./workspace-runs.repo.ts";

/** A run of the Owner's Runs: who asked by name, and how long it took from being asked for to its end. */
export type WorkspaceRun = WorkspaceRunRow & {
  requesterName: string;
  /** From when it was asked for to its end, the wait in its agent's queue included; empty while it is not finished. */
  durationMs: number | null;
};

/** A page of runs, where the next one starts, and the count and cost of every run that passes the filter. */
export type WorkspaceRunsPage = {
  runs: WorkspaceRun[];
  next: RunCursor | null;
  total: { count: number; costMicroUsd: number };
};

/**
 * The Owner's Runs, in Manage (#22): the workspace's runs, newest first, a page of `limit` at a time, filtered by
 * period, Room, agent and state, with the total of the period. Only an Owner sees them.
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
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(page.map((row) => row.requestedBy))]);
  const runs = page.map((row) => {
    const requesterName = names.get(row.requestedBy);
    // run.requested_by points to the person's workspace row, which is kept when they leave (ADR-0024).
    if (requesterName === undefined) throw new Error("A run has no person of the workspace who asked for it");
    // The API stamps when it was asked for and the worker when it ended: two clocks, which may disagree a little.
    const durationMs = row.finishedAt === null ? null : Math.max(row.finishedAt.getTime() - row.createdAt.getTime(), 0);
    return { ...row, requesterName, durationMs };
  });
  const last = page.at(-1);
  const next = rows.length > query.limit && last ? { createdAt: last.createdAt, id: last.id } : null;
  return ok({ runs, next, total });
}
