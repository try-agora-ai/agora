import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import type { WorkspaceRunRow } from "./workspace-runs.repo.ts";

/** A run of the Owner's Runs: who asked by name, and how long it took from being asked for to its end. */
export type WorkspaceRun = WorkspaceRunRow & {
  requesterName: string;
  /** From when it was asked for to its end, the wait in its agent's queue included; empty while it is not finished. */
  durationMs: number | null;
};

/** The runs of the Owner's Runs, each with the name of who asked for it and how long it took. */
export async function withRequesters(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  rows: WorkspaceRunRow[],
): Promise<WorkspaceRun[]> {
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(rows.map((row) => row.requestedBy))]);
  return rows.map((row) => {
    const requesterName = names.get(row.requestedBy);
    // run.requested_by points to the person's workspace row, which is kept when they leave (ADR-0024).
    if (requesterName === undefined) throw new Error("A run has no person of the workspace who asked for it");
    // The API stamps when it was asked for and the worker when it ended: two clocks, which may disagree a little.
    const durationMs = row.finishedAt === null ? null : Math.max(row.finishedAt.getTime() - row.createdAt.getTime(), 0);
    return { ...row, requesterName, durationMs };
  });
}
