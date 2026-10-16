import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { agent, agentVersion } from "../agents/index.ts";
import { isRunFailure, isRunLimit, type RunFailure, type RunLimit, type RunStatus, room } from "../rooms/index.ts";
import type { RunSpent } from "./run-budget.ts";
import { run } from "./runs.schema.ts";

/** How a done run ended (#19): its reply posted, or why the reply did not enter the Room. */
export type DoneOutcome = "posted" | "requester_lost_access" | "agent_not_in_room" | "held";

/** How a finished run ended: done (#19), stopped at a limit or failed (#20). Each value belongs to one status. */
export type RunOutcome = DoneOutcome | RunLimit | RunFailure;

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
  /** Empty while the run is not done, and for a run done before #19. */
  outcome: RunOutcome | null;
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
  outcome: run.outcome,
};

const asStatus = (status: string): RunStatus => {
  // The check constraint on run.status allows only these.
  if (
    status === "queued" ||
    status === "working" ||
    status === "done" ||
    status === "limit_reached" ||
    status === "failed"
  ) {
    return status;
  }
  throw new Error(`run.status has an unknown value: ${status}`);
};

const asOutcome = (outcome: string | null): RunOutcome | null => {
  // The check constraint on run.outcome allows only these.
  if (
    outcome === null ||
    outcome === "posted" ||
    outcome === "requester_lost_access" ||
    outcome === "agent_not_in_room" ||
    outcome === "held" ||
    isRunLimit(outcome) ||
    isRunFailure(outcome)
  ) {
    return outcome;
  }
  throw new Error(`run.outcome has an unknown value: ${outcome}`);
};

const toRecord = (
  row: Omit<RunRecord, "status" | "outcome"> & { status: string; outcome: string | null },
): RunRecord => ({
  ...row,
  status: asStatus(row.status),
  outcome: asOutcome(row.outcome),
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
 * Moves the run from `from` to `to`, stamping when it started or finished, and how it ended when it finished; false
 * when it is not in `from` (another step moved it already). A transition of state, so `UPDATE … WHERE status = …
 * RETURNING` and no lock (skill `arquitetura`).
 */
export async function transitionRun(
  tx: Tx,
  auth: AuthContext,
  change:
    | { runId: string; from: RunStatus; to: "queued" | "working"; at: Date }
    | { runId: string; from: RunStatus; to: "done" | "limit_reached" | "failed"; at: Date; outcome: RunOutcome },
): Promise<boolean> {
  const stamp =
    "outcome" in change
      ? { finishedAt: change.at, outcome: change.outcome }
      : change.to === "working"
        ? { startedAt: change.at }
        : {};
  const rows = await tx
    .update(run)
    .set({ status: change.to, ...stamp })
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, change.runId), eq(run.status, change.from)))
    .returning({ id: run.id });
  return rows.length > 0;
}

/**
 * Keeps what the run spent at the end of one attempt of its model's turn (#22). `spent` is the run's whole, carried
 * from attempt to attempt by the heartbeat (ADR-0036): it only grows, so `greatest` keeps a late write of an attempt
 * Temporal already gave up on from lowering it. The tokens are this attempt's own, added.
 */
export async function recordRunSpent(
  db: Db,
  auth: AuthContext,
  input: { runId: string; spent: RunSpent; inputTokens: number; outputTokens: number },
): Promise<void> {
  await db
    .update(run)
    .set({
      steps: sql`greatest(${run.steps}, ${input.spent.steps})`,
      activeMs: sql`greatest(${run.activeMs}, ${input.spent.activeMs})`,
      costMicroUsd: sql`greatest(${run.costMicroUsd}, ${input.spent.costMicroUsd})`,
      inputTokens: sql`${run.inputTokens} + ${input.inputTokens}`,
      outputTokens: sql`${run.outputTokens} + ${input.outputTokens}`,
    })
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, input.runId)));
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

/** A run that stopped or failed and whose Room line nobody dismissed yet (#20). */
export type UndismissedRun = Pick<RunRecord, "id" | "agentId" | "triggerSeq" | "requestedBy" | "status" | "outcome">;

/** The runs of the Room that stopped or failed and that nobody dismissed, in the order they were asked for. */
export async function findUndismissedRuns(db: Db | Tx, auth: AuthContext, roomId: string): Promise<UndismissedRun[]> {
  const rows = await db
    .select(runColumns)
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        inArray(run.status, ["limit_reached", "failed"]),
        isNull(run.dismissedAt),
      ),
    )
    .orderBy(asc(run.createdAt), asc(run.id));
  return rows.map(toRecord);
}

/**
 * Dismisses the Room line of a run of `roomId` that stopped or failed (#20); false when it is not one, or someone
 * dismissed it already. A transition, so `UPDATE … WHERE … RETURNING` (skill `arquitetura`).
 */
export async function markRunDismissed(
  tx: Tx,
  auth: AuthContext,
  change: { roomId: string; runId: string; at: Date },
): Promise<boolean> {
  const rows = await tx
    .update(run)
    .set({ dismissedAt: change.at, dismissedBy: auth.userId })
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, change.roomId),
        eq(run.id, change.runId),
        inArray(run.status, ["limit_reached", "failed"]),
        isNull(run.dismissedAt),
      ),
    )
    .returning({ id: run.id });
  return rows.length > 0;
}

/** What the Owner's Runs filter by (#22): when the runs were asked for, `from` included and `to` not, and where. */
export type WorkspaceRunFilter = {
  from?: Date | undefined;
  to?: Date | undefined;
  roomId?: string | undefined;
  agentId?: string | undefined;
  status?: RunStatus | undefined;
};

/** A run as the Owner's Runs show it: ids, names, state and what it spent; never anything of the conversation. */
export type WorkspaceRunRow = {
  id: string;
  roomId: string;
  roomName: string;
  agentId: string;
  agentName: string;
  agentVersionId: string;
  /** The version's number: 1 when the agent was created, one more on each saved change. */
  agentVersion: number;
  model: string;
  requestedBy: string;
  status: RunStatus;
  outcome: RunOutcome | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  steps: number;
  activeMs: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
};

const workspaceRunColumns = {
  id: run.id,
  roomId: run.roomId,
  roomName: room.name,
  agentId: run.agentId,
  agentName: agent.name,
  agentVersionId: run.agentVersionId,
  agentVersion: agentVersion.number,
  model: agentVersion.model,
  requestedBy: run.requestedBy,
  status: run.status,
  outcome: run.outcome,
  createdAt: run.createdAt,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  steps: run.steps,
  activeMs: run.activeMs,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  costMicroUsd: run.costMicroUsd,
};

const toWorkspaceRunRow = (
  row: Omit<WorkspaceRunRow, "status" | "outcome"> & { status: string; outcome: string | null },
): WorkspaceRunRow => ({ ...row, status: asStatus(row.status), outcome: asOutcome(row.outcome) });

const whereWorkspaceRuns = (auth: AuthContext, filter: WorkspaceRunFilter) =>
  and(
    inWorkspace(run.workspaceId, auth),
    filter.from === undefined ? undefined : gte(run.createdAt, filter.from),
    filter.to === undefined ? undefined : lt(run.createdAt, filter.to),
    filter.roomId === undefined ? undefined : eq(run.roomId, filter.roomId),
    filter.agentId === undefined ? undefined : eq(run.agentId, filter.agentId),
    filter.status === undefined ? undefined : eq(run.status, filter.status),
  );

/**
 * The workspace's runs that pass `filter`, newest first, and only those before `before` in that order: a page of the
 * Owner's Runs (#22). The agent's name is its current one; the model is its version's, the one the run used.
 */
export async function findWorkspaceRuns(
  db: Db,
  auth: AuthContext,
  query: WorkspaceRunFilter & { before?: RunCursor | undefined; limit: number },
): Promise<WorkspaceRunRow[]> {
  const { before } = query;
  const rows = await db
    .select(workspaceRunColumns)
    .from(run)
    // The foreign keys of run make every join find its row, in the same workspace.
    .innerJoin(room, and(eq(room.workspaceId, run.workspaceId), eq(room.id, run.roomId)))
    .innerJoin(agent, and(eq(agent.workspaceId, run.workspaceId), eq(agent.id, run.agentId)))
    .innerJoin(agentVersion, and(eq(agentVersion.agentId, run.agentId), eq(agentVersion.id, run.agentVersionId)))
    .where(
      and(
        whereWorkspaceRuns(auth, query),
        before &&
          or(lt(run.createdAt, before.createdAt), and(eq(run.createdAt, before.createdAt), lt(run.id, before.id))),
      ),
    )
    .orderBy(desc(run.createdAt), desc(run.id))
    .limit(query.limit);
  return rows.map(toWorkspaceRunRow);
}

/** One run of the workspace, as the Owner's Runs show it. */
export async function findWorkspaceRun(db: Db, auth: AuthContext, runId: string): Promise<WorkspaceRunRow | undefined> {
  const [row] = await db
    .select(workspaceRunColumns)
    .from(run)
    .innerJoin(room, and(eq(room.workspaceId, run.workspaceId), eq(room.id, run.roomId)))
    .innerJoin(agent, and(eq(agent.workspaceId, run.workspaceId), eq(agent.id, run.agentId)))
    .innerJoin(agentVersion, and(eq(agentVersion.agentId, run.agentId), eq(agentVersion.id, run.agentVersionId)))
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  return row && toWorkspaceRunRow(row);
}

/** How many of the workspace's runs pass `filter`, and what they cost in all: the total of the Owner's period. */
export async function sumWorkspaceRuns(
  db: Db,
  auth: AuthContext,
  filter: WorkspaceRunFilter,
): Promise<{ count: number; costMicroUsd: number }> {
  const [row] = await db
    .select({
      count: sql<number>`count(*)`.mapWith(Number),
      costMicroUsd: sql<number>`coalesce(sum(${run.costMicroUsd}), 0)`.mapWith(Number),
    })
    .from(run)
    .where(whereWorkspaceRuns(auth, filter));
  return row ?? { count: 0, costMicroUsd: 0 };
}
