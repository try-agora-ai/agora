import { and, asc, eq, gt, inArray, lt, or } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { RunStatus } from "../rooms/index.ts";
import { run } from "./runs.schema.ts";

/** A run as the code reads it. */
export type RunRecord = {
  id: string;
  workspaceId: string;
  roomId: string;
  agentId: string;
  agentVersionId: string;
  triggerSeq: number;
  requestedBy: string;
  status: RunStatus;
  createdAt: Date;
};

const runColumns = {
  id: run.id,
  workspaceId: run.workspaceId,
  roomId: run.roomId,
  agentId: run.agentId,
  agentVersionId: run.agentVersionId,
  triggerSeq: run.triggerSeq,
  requestedBy: run.requestedBy,
  status: run.status,
  createdAt: run.createdAt,
};

const asStatus = (status: string): RunStatus => {
  // The check constraint on run.status allows only these.
  if (status === "queued" || status === "working" || status === "done") return status;
  throw new Error(`run.status has an unknown value: ${status}`);
};

const toRecord = (row: Omit<RunRecord, "status"> & { status: string }): RunRecord => ({
  ...row,
  status: asStatus(row.status),
});

/**
 * Writes a queued run; nothing when the same message already asked the same agent (the unique index). Only
 * `queueRuns` calls it, inside the transaction that writes the queued event.
 */
export async function insertQueuedRun(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; agentId: string; agentVersionId: string; triggerSeq: number; createdAt: Date },
): Promise<boolean> {
  const rows = await tx
    .insert(run)
    .values({ ...values, workspaceId: auth.workspaceId, requestedBy: auth.userId, status: "queued" })
    .onConflictDoNothing({ target: [run.roomId, run.triggerSeq, run.agentId] })
    .returning({ id: run.id });
  return rows.length > 0;
}

export async function findRun(db: Db | Tx, auth: AuthContext, runId: string): Promise<RunRecord | undefined> {
  const [row] = await db
    .select(runColumns)
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  return row && toRecord(row);
}

/**
 * Moves the run from `from` to `to`, stamping when it started or finished; false when it is not in `from` (another
 * step moved it already). A transition of state, so `UPDATE … WHERE status = … RETURNING` and no lock (skill
 * `arquitetura`).
 */
export async function transitionRun(
  tx: Tx,
  auth: AuthContext,
  change: { runId: string; from: RunStatus; to: RunStatus; at: Date },
): Promise<boolean> {
  const stamp =
    change.to === "working" ? { startedAt: change.at } : change.to === "done" ? { finishedAt: change.at } : {};
  const rows = await tx
    .update(run)
    .set({ status: change.to, ...stamp })
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, change.runId), eq(run.status, change.from)))
    .returning({ id: run.id });
  return rows.length > 0;
}

/** A place in the order of runs by when they were asked for, then by id: where a sweep across workspaces stopped. */
export type RunCursor = { createdAt: Date; id: string };

/**
 * Runs in one of `statuses` that were asked for before `before`, of every workspace, in the order of when they were
 * asked for, and only those after `after` in that order: the worker's sweeps read them without anyone acting in a
 * workspace. Only ids and state, no content.
 */
export async function dangerouslyFindRunsAcrossWorkspaces(
  db: Db,
  query: { statuses: RunStatus[]; before: Date; after?: RunCursor | undefined; limit: number },
): Promise<RunRecord[]> {
  const { after } = query;
  const rows = await db
    .select(runColumns)
    .from(run)
    .where(
      and(
        inArray(run.status, query.statuses),
        lt(run.createdAt, query.before),
        after && or(gt(run.createdAt, after.createdAt), and(eq(run.createdAt, after.createdAt), gt(run.id, after.id))),
      ),
    )
    .orderBy(asc(run.createdAt), asc(run.id))
    .limit(query.limit);
  return rows.map(toRecord);
}
