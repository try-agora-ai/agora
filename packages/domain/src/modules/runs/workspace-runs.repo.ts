import { and, desc, eq, gte, lt, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import {
  type AgentRuntimeFailureReason,
  type BillingPath,
  isAgentRuntimeFailureReason,
} from "../../ports/agent-runtime.ts";
import { agent, agentVersion } from "../agents/index.ts";
import { auditEntry, isSharedRoom, type RunStatus, room } from "../rooms/index.ts";
import { asOutcome, asStatus, type RunCursor, type RunOutcome } from "./runs.repo.ts";
import { approval, run } from "./runs.schema.ts";

// #22: the reads of the Owner's Runs, in Manage, across the workspace's runs with their Room, agent and version.

/** What the Owner's Runs filter by (#22): when the runs were asked for, `from` included and `to` not, and where. */
export type WorkspaceRunFilter = {
  from?: Date | undefined;
  to?: Date | undefined;
  roomId?: string | undefined;
  agentId?: string | undefined;
  status?: RunStatus | undefined;
  /** #311: the runs whose reply the gate held or redid before releasing it, or those the Output Checker flagged. */
  decision?: RunDecisionFilter | undefined;
};

/** #311: the decision filter of the Owner's Runs (epic #3, P11). */
type RunDecisionFilter = "held_or_redone" | "flagged";

/**
 * #311: what the Room Output Gate decided about the run's reply, from the log of audit (ADR-0060): released at once,
 * released after `redoCount` redos (`redone`), or held after them; `null` while it has not decided, or never will.
 */
type RunGateSummary = { decision: "released" | "redone" | "held"; redoCount: number } | null;

/** #311: the Output Checker's verdict on the run's posted reply (ADR-0057), `null` before it answers or with no post. */
type RunCheckerVerdict = "passed" | "flagged" | "failed" | null;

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
  /** #1157: why the model could not be reached, before any answer of the provider; empty for any other end. */
  modelFailureReason: AgentRuntimeFailureReason | null;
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
  /** #1313: how the run's calls reached the model; empty for a run that never called it, or one from before #1313. */
  billingPath: BillingPath | null;
  /** #233: the run this one repeats, launched by "Try again"; and the run that repeats this one. */
  retryOf: string | null;
  retriedBy: string | null;
  gate: RunGateSummary;
  checker: RunCheckerVerdict;
  /** #626: it waits for who asked to connect their own account, not for a decision on a write. */
  waitingForAccount: boolean;
};

// #233: the run that repeats a run, at most one (the unique index on `retry_of`).
const retry = alias(run, "retry");

// #311: the run's entries in the log of audit, each predicate the one of its unique index, which then serves it.
const ofRun = sql`${auditEntry.workspaceId} = ${run.workspaceId} and ${auditEntry.runId} = ${run.id}`;
const gateEnd = sql<string | null>`(select ${auditEntry.type} from ${auditEntry} where ${ofRun}
  and ${auditEntry.type} in ('gate.released', 'gate.held') limit 1)`;
const redoCount = sql<number>`(select count(*) from ${auditEntry} where ${ofRun}
  and ${auditEntry.type} = 'gate.redone')`.mapWith(Number);
const checkerType = sql<string | null>`(select ${auditEntry.type} from ${auditEntry} where ${ofRun}
  and ${auditEntry.type} like 'output_check.%' limit 1)`;

// #626: a request for the requester's own account pending on the run.
const waitingForAccount = sql<boolean>`exists (select 1 from ${approval} where ${approval.workspaceId} = ${run.workspaceId}
  and ${approval.runId} = ${run.id} and ${approval.status} = 'pending' and ${approval.kind} = 'account')`;

const DECISION_FILTERS: Record<RunDecisionFilter, SQL> = {
  held_or_redone: sql`(${gateEnd} = 'gate.held' or (${gateEnd} = 'gate.released' and ${redoCount} > 0))`,
  flagged: sql`${checkerType} = 'output_check.flagged'`,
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
  modelFailureReason: run.modelFailureReason,
  createdAt: run.createdAt,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  steps: run.steps,
  activeMs: run.activeMs,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  costMicroUsd: run.costMicroUsd,
  unknownUsageCalls: run.unknownUsageCalls,
  billingPath: run.billingPath,
  retryOf: run.retryOf,
  retriedBy: retry.id,
  gateEnd,
  redoCount,
  checkerType,
  waitingForAccount,
};

type SelectedRun = Omit<
  WorkspaceRunRow,
  "status" | "outcome" | "modelFailureReason" | "billingPath" | "gate" | "checker"
> & {
  billingPath: string | null;
  status: string;
  outcome: string | null;
  modelFailureReason: string | null;
  gateEnd: string | null;
  redoCount: number;
  checkerType: string | null;
};

function toWorkspaceRunRow({ gateEnd, redoCount, checkerType, ...row }: SelectedRun): WorkspaceRunRow {
  return {
    ...row,
    status: asStatus(row.status),
    outcome: asOutcome(row.outcome),
    modelFailureReason: asModelFailureReason(row.modelFailureReason),
    billingPath: asBillingPath(row.billingPath),
    gate: gateOf(gateEnd, redoCount),
    checker: checkerOf(checkerType),
  };
}

/** #1157: the check constraint on run.model_failure_reason allows only the runtime's closed reasons. */
function asModelFailureReason(reason: string | null): AgentRuntimeFailureReason | null {
  if (reason === null || isAgentRuntimeFailureReason(reason)) return reason;
  throw new Error(`run.model_failure_reason has an unknown value: ${reason}`);
}

/** #1313: the check constraint on run.billing_path allows only the two paths. */
function asBillingPath(path: string | null): BillingPath | null {
  if (path === null || path === "api" || path === "subscription") return path;
  throw new Error(`run.billing_path has an unknown value: ${path}`);
}

function gateOf(end: string | null, redoCount: number): RunGateSummary {
  if (end === "gate.held") return { decision: "held", redoCount };
  if (end === "gate.released") return { decision: redoCount > 0 ? "redone" : "released", redoCount };
  // A redo with no end yet: the run is still generating its reply, and the gate has not decided.
  if (end === null) return null;
  throw new Error("audit_entry has an end of the gate of an unknown type");
}

function checkerOf(type: string | null): RunCheckerVerdict {
  if (type === null) return null;
  if (type === "output_check.passed") return "passed";
  if (type === "output_check.flagged") return "flagged";
  if (type === "output_check.failed") return "failed";
  throw new Error("audit_entry has an output check of an unknown type");
}

const whereWorkspaceRuns = (auth: AuthContext, filter: WorkspaceRunFilter) =>
  and(
    inWorkspace(run.workspaceId, auth),
    // ADR-0086: a run of a personal conversation is its owner's; the workspace's Runs never show nor count it.
    sql`exists (select 1 from ${room} where ${room.workspaceId} = ${run.workspaceId} and ${room.id} = ${run.roomId}
      and ${isSharedRoom})`,
    filter.from === undefined ? undefined : gte(run.createdAt, filter.from),
    filter.to === undefined ? undefined : lt(run.createdAt, filter.to),
    filter.roomId === undefined ? undefined : eq(run.roomId, filter.roomId),
    filter.agentId === undefined ? undefined : eq(run.agentId, filter.agentId),
    filter.status === undefined ? undefined : eq(run.status, filter.status),
    filter.decision === undefined ? undefined : DECISION_FILTERS[filter.decision],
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
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId), isSharedRoom))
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

/** #949: how many runs and what they cost, of one agent, one person or one day of the period. */
type UsageSum = { count: number; costMicroUsd: number };

const usageSum = {
  count: sql<number>`count(*)`.mapWith(Number),
  costMicroUsd: sql<number>`coalesce(sum(${run.costMicroUsd}), 0)`.mapWith(Number),
};
const mostSpentFirst = [desc(sql`coalesce(sum(${run.costMicroUsd}), 0)`), desc(sql`count(*)`)];

/** #949: the `limit` agents whose runs in `filter` cost the most, with their current name. */
export async function sumWorkspaceRunsByAgent(
  db: Db,
  auth: AuthContext,
  filter: WorkspaceRunFilter,
  limit: number,
): Promise<Array<UsageSum & { agentId: string; agentName: string }>> {
  return db
    .select({ agentId: run.agentId, agentName: agent.name, ...usageSum })
    .from(run)
    .innerJoin(agent, and(eq(agent.workspaceId, run.workspaceId), eq(agent.id, run.agentId)))
    .where(whereWorkspaceRuns(auth, filter))
    .groupBy(run.agentId, agent.name)
    .orderBy(...mostSpentFirst, agent.name)
    .limit(limit);
}

/** #949: the `limit` people whose runs in `filter` cost the most. */
export async function sumWorkspaceRunsByRequester(
  db: Db,
  auth: AuthContext,
  filter: WorkspaceRunFilter,
  limit: number,
): Promise<Array<UsageSum & { userId: string }>> {
  return db
    .select({ userId: run.requestedBy, ...usageSum })
    .from(run)
    .where(whereWorkspaceRuns(auth, filter))
    .groupBy(run.requestedBy)
    .orderBy(...mostSpentFirst, run.requestedBy)
    .limit(limit);
}

/** #949: the runs in `filter` of each day, as a day is in `timeZone` (an IANA name), oldest first; days with none left out. */
export async function sumWorkspaceRunsByDay(
  db: Db,
  auth: AuthContext,
  filter: WorkspaceRunFilter,
  timeZone: string,
): Promise<Array<UsageSum & { day: string }>> {
  const day = sql<string>`to_char(${run.createdAt} at time zone ${timeZone}, 'YYYY-MM-DD')`;
  return (
    db
      .select({ day, ...usageSum })
      .from(run)
      .where(whereWorkspaceRuns(auth, filter))
      // By position: the time zone is a parameter, and two placeholders would not be the same expression to Postgres.
      .groupBy(sql`1`)
      .orderBy(sql`1`)
  );
}
