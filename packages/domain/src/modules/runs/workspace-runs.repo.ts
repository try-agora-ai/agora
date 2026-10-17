import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { agent, agentVersion } from "../agents/index.ts";
import { type RunStatus, room } from "../rooms/index.ts";
import { asOutcome, asStatus, type RunCursor, type RunOutcome } from "./runs.repo.ts";
import { run } from "./runs.schema.ts";

// #22: the reads of the Owner's Runs, in Manage, across the workspace's runs with their Room, agent and version.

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
  /** #37: the calls whose usage never arrived; above zero, `costMicroUsd` leaves them out. */
  unknownUsageCalls: number;
  /** #233: the run this one repeats, launched by "Try again"; and the run that repeats this one. */
  retryOf: string | null;
  retriedBy: string | null;
};

// #233: the run that repeats a run, at most one (the unique index on `retry_of`).
const retry = alias(run, "retry");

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
  unknownUsageCalls: run.unknownUsageCalls,
  retryOf: run.retryOf,
  retriedBy: retry.id,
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
    .leftJoin(retry, and(eq(retry.workspaceId, run.workspaceId), eq(retry.retryOf, run.id)))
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
    .leftJoin(retry, and(eq(retry.workspaceId, run.workspaceId), eq(retry.retryOf, run.id)))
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
