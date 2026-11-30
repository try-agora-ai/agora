import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { AgentRuntimeFailureReason, BillingPath } from "../../ports/agent-runtime.ts";
import { agentVersion } from "../agents/index.ts";
import {
  isRunCancellation,
  isRunFailure,
  isRunLimit,
  isRunStop,
  type RunCancellation,
  type RunFailure,
  type RunLimit,
  type RunStatus,
  type RunStop,
} from "../rooms/index.ts";
import type { RunSpent } from "./run-budget.ts";
import { run, runToolCall, runWelcome } from "./runs.schema.ts";

/** How a done run ended (#19): its reply posted, or why the reply did not enter the Room. */
export type DoneOutcome = "posted" | "requester_lost_access" | "agent_not_in_room" | "held";

/**
 * How a finished run ended: done (#19), stopped at a limit or failed (#20), cancelled (#37), stopped by a person or
 * removed from the queue (#387). Each value belongs to one status.
 */
export type RunOutcome = DoneOutcome | RunLimit | RunFailure | RunCancellation | RunStop;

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
  /** #233: the run this one repeats, launched by "Try again"; empty for a run a mention asked for. */
  retryOf: string | null;
  /** #305: the version of the Room's permissions its generation began with; empty for a run begun before #305. */
  permissionsVersion: number | null;
  /** #307: the Collections the chunks its posted reply cites came from; empty when not known (see the column). */
  originCollectionIds: string[] | null;
  /** #387: the person who stopped the run or removed it from the queue; empty for any other run. */
  stoppedBy: string | null;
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
  retryOf: run.retryOf,
  permissionsVersion: run.permissionsVersion,
  originCollectionIds: run.originCollectionIds,
  stoppedBy: run.stoppedBy,
};

/** The status of a run row; shared with `workspace-runs.repo.ts`, which reads the same table. */
export const asStatus = (status: string): RunStatus => {
  // The check constraint on run.status allows only these.
  if (
    status === "queued" ||
    status === "working" ||
    status === "awaiting_approval" ||
    status === "done" ||
    status === "limit_reached" ||
    status === "failed" ||
    status === "cancelled"
  ) {
    return status;
  }
  throw new Error(`run.status has an unknown value: ${status}`);
};

/** The outcome of a run row; shared with `workspace-runs.repo.ts`. */
export const asOutcome = (outcome: string | null): RunOutcome | null => {
  // The check constraint on run.outcome allows only these.
  if (
    outcome === null ||
    outcome === "posted" ||
    outcome === "requester_lost_access" ||
    outcome === "agent_not_in_room" ||
    outcome === "held" ||
    isRunLimit(outcome) ||
    isRunFailure(outcome) ||
    isRunCancellation(outcome) ||
    isRunStop(outcome)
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
    .onConflictDoNothing({ target: [run.roomId, run.triggerSeq, run.agentId], where: sql`${run.retryOf} is null` })
    .returning({ id: run.id });
  return rows.length > 0;
}

/**
 * Writes the queued run that repeats `retryOf` (#233), for the same message and agent, asked by whoever clicked "Try
 * again". Only `retryRun` calls it, inside the transaction that writes its queued event, under the Room's lock; the
 * unique index on `retry_of` refuses a second one.
 */
export async function insertRetryRun(
  tx: Tx,
  auth: AuthContext,
  values: {
    id: string;
    retryOf: string;
    roomId: string;
    agentId: string;
    agentVersionId: string;
    triggerSeq: number;
    createdAt: Date;
  },
): Promise<void> {
  await tx.insert(run).values({ ...values, workspaceId: auth.workspaceId, requestedBy: auth.userId, status: "queued" });
}

/**
 * #440: the Room's runs not finished yet, queued, working or waiting for an approval, the oldest first; read under the
 * Room's lock by the archive that cancels them.
 */
export async function findOpenRuns(db: Db | Tx, auth: AuthContext, roomId: string): Promise<RunRecord[]> {
  const rows = await db
    .select(runColumns)
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        inArray(run.status, ["queued", "working", "awaiting_approval"]),
      ),
    )
    .orderBy(asc(run.createdAt), asc(run.id));
  return rows.map(toRecord);
}

export async function findRun(db: Db | Tx, auth: AuthContext, runId: string): Promise<RunRecord | undefined> {
  const [row] = await db
    .select(runColumns)
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  return row && toRecord(row);
}

/** #1217 (call-latency): when the run began working; empty while it waits in its Room's schedule. */
export async function findRunStartedAt(db: Db | Tx, auth: AuthContext, runId: string): Promise<Date | null> {
  const [row] = await db
    .select({ startedAt: run.startedAt })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  return row?.startedAt ?? null;
}

/**
 * ADR-0097: whether a run of the conversation is at work: not ended, and nobody stopped it. A run someone stopped no
 * longer counts, though its workflow may not have ended it yet: what is written after the stop does not wait for it.
 */
export async function hasRunInProgress(db: Db | Tx, auth: AuthContext, roomId: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.roomId, roomId), isNull(run.outcome), isNull(run.stoppedBy)))
    .limit(1);
  return row !== undefined;
}

/** ADR-0094: whether the run has an outcome, as the check constraints give every run that finished. */
export async function hasRunEnded(db: Db | Tx, auth: AuthContext, runId: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId), isNotNull(run.outcome)))
    .limit(1);
  return row !== undefined;
}

/** ADR-0097: the conversation's runs still queued, whose launch may have been lost (ADR-0034). */
export async function findQueuedRunsOfRoom(db: Db | Tx, auth: AuthContext, roomId: string): Promise<RunRecord[]> {
  const rows = await db
    .select(runColumns)
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.roomId, roomId), eq(run.status, "queued")));
  return rows.map(toRecord);
}

/** #1328: whether any run of the Room answers the message at `triggerSeq`: its turn was already taken. */
export async function hasRunForTrigger(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  triggerSeq: number,
): Promise<boolean> {
  const found = await db.$count(
    run,
    and(inWorkspace(run.workspaceId, auth), eq(run.roomId, roomId), eq(run.triggerSeq, triggerSeq)),
  );
  return found > 0;
}

/** ADR-0097: the last message a run of the Room answers before `seq`, 0 when none does. */
export async function findTriggerSeqBefore(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  seq: number = Number.MAX_SAFE_INTEGER,
): Promise<number> {
  const [row] = await db
    .select({ seq: run.triggerSeq })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.roomId, roomId), lt(run.triggerSeq, seq)))
    .orderBy(desc(run.triggerSeq))
    .limit(1);
  return row?.seq ?? 0;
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
    /** #386: the run pauses on a write, and goes on once it is decided; it keeps when it first started. */
    | { runId: string; from: "working"; to: "awaiting_approval" }
    | { runId: string; from: "awaiting_approval"; to: "working" }
    /** #387: the run a person removed from the queue, which never starts, and who removed it. */
    | { runId: string; from: "queued"; to: "cancelled"; at: Date; outcome: "removed_from_queue"; stoppedBy: string }
    | {
        runId: string;
        /** #387: a stopped run ends from either state it may be stopped in. */
        from: RunStatus | readonly RunStatus[];
        to: "done" | "limit_reached" | "failed" | "cancelled";
        at: Date;
        outcome: RunOutcome;
        /** #307: written by the post, with the reply. */
        originCollectionIds?: string[] | null;
        /** #1157: why the model could not be reached, for a failed run. */
        modelFailureReason?: AgentRuntimeFailureReason | undefined;
      },
): Promise<boolean> {
  const stamp =
    "outcome" in change
      ? {
          finishedAt: change.at,
          outcome: change.outcome,
          ...("originCollectionIds" in change &&
            change.originCollectionIds !== undefined && { originCollectionIds: change.originCollectionIds }),
          ...("stoppedBy" in change && { stoppedBy: change.stoppedBy }),
          ...("modelFailureReason" in change &&
            change.modelFailureReason !== undefined && { modelFailureReason: change.modelFailureReason }),
        }
      : "at" in change && change.to === "working"
        ? { startedAt: change.at }
        : {};
  const rows = await tx
    .update(run)
    .set({ status: change.to, ...stamp })
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.id, change.runId),
        typeof change.from === "string" ? eq(run.status, change.from) : inArray(run.status, [...change.from]),
        // #387: accepting a stop wins over every final effect that has not begun, including a post or a failure.
        "outcome" in change && change.outcome !== "stopped" && change.outcome !== "removed_from_queue"
          ? isNull(run.stoppedBy)
          : undefined,
      ),
    )
    .returning({ id: run.id });
  return rows.length > 0;
}

/** #387: whether a person stopped the run; read under the Room's lock by the post and the request for an approval. */
export async function isRunStopped(tx: Db | Tx, auth: AuthContext, runId: string): Promise<boolean> {
  const [row] = await tx
    .select({ stoppedBy: run.stoppedBy })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  return row !== undefined && row.stoppedBy !== null;
}

/**
 * #387: records who stopped a run that works or waits for an approval, the first one only: false when it is in neither
 * state, or someone stopped it already. Under the Room's lock, which the post and the request for an approval take to
 * read it. A transition, so `UPDATE … WHERE … RETURNING` (skill `arquitetura`).
 */
export async function markRunStopped(
  tx: Tx,
  auth: AuthContext,
  change: { runId: string; stoppedBy: string },
): Promise<boolean> {
  const rows = await tx
    .update(run)
    .set({ stoppedBy: change.stoppedBy })
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.id, change.runId),
        inArray(run.status, ["working", "awaiting_approval"]),
        isNull(run.stoppedBy),
      ),
    )
    .returning({ id: run.id });
  return rows.length > 0;
}

/**
 * #305, G0: the version of the Room's permissions the run's generation begins with, written again at each one; false
 * when the run is not in the workspace.
 */
export async function recordPermissionsVersion(
  db: Db,
  auth: AuthContext,
  input: { runId: string; permissionsVersion: number },
): Promise<boolean> {
  const rows = await db
    .update(run)
    .set({ permissionsVersion: input.permissionsVersion })
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, input.runId)))
    .returning({ id: run.id });
  return rows.length > 0;
}

/**
 * Keeps what the run spent at the end of one attempt of its model's turn (#22). `spent` is the run's whole, carried
 * from attempt to attempt by the heartbeat (ADR-0036): it only grows, so `greatest` keeps a late write of an attempt
 * Temporal already gave up on from lowering it. The tokens are this attempt's own, added. The calls whose usage is
 * unknown (#37) are the run's total too, as the heartbeat carries them.
 */
export async function recordRunSpent(
  db: Db,
  auth: AuthContext,
  input: {
    runId: string;
    spent: RunSpent;
    inputTokens: number;
    outputTokens: number;
    unknownUsageCalls: number;
    /** #1313: the path this attempt's calls took; left as it was when the attempt made none. */
    billingPath?: BillingPath | undefined;
  },
): Promise<void> {
  await db
    .update(run)
    .set({
      steps: sql`greatest(${run.steps}, ${input.spent.steps})`,
      activeMs: sql`greatest(${run.activeMs}, ${input.spent.activeMs})`,
      costMicroUsd: sql`greatest(${run.costMicroUsd}, ${input.spent.costMicroUsd})`,
      unknownUsageCalls: sql`greatest(${run.unknownUsageCalls}, ${input.unknownUsageCalls})`,
      inputTokens: sql`${run.inputTokens} + ${input.inputTokens}`,
      outputTokens: sql`${run.outputTokens} + ${input.outputTokens}`,
      ...(input.billingPath !== undefined && { billingPath: input.billingPath }),
    })
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, input.runId)));
}

/**
 * #305: what the run spent so far, as the attempts of its model's turns recorded it (`recordRunSpent`); undefined when
 * the run is not in the workspace.
 */
export async function findRunSpent(
  db: Db,
  auth: AuthContext,
  runId: string,
): Promise<{ spent: RunSpent; unknownUsageCalls: number } | undefined> {
  const [row] = await db
    .select({
      steps: run.steps,
      activeMs: run.activeMs,
      costMicroUsd: run.costMicroUsd,
      unknownUsageCalls: run.unknownUsageCalls,
    })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  if (!row) return undefined;
  const { unknownUsageCalls, ...spent } = row;
  return { spent, unknownUsageCalls };
}

/** A place in the order of runs by when they were asked for, then by id: where a sweep across workspaces stopped. */
export type RunCursor = { createdAt: Date; id: string };

/**
 * Runs in one of `statuses` that were asked for before `before`, of every workspace, in the order of when they were
 * asked for, and only those after `after` in that order: the worker's sweeps read them without anyone acting in a
 * workspace. #1116: `startedBefore`, only those that also began working before it. Only ids and state, no content.
 */
export async function dangerouslyFindRunsAcrossWorkspaces(
  db: Db,
  query: {
    statuses: RunStatus[];
    before: Date;
    startedBefore?: Date | undefined;
    after?: RunCursor | undefined;
    limit: number;
  },
): Promise<RunRecord[]> {
  const { after } = query;
  const rows = await db
    .select(runColumns)
    .from(run)
    .where(
      and(
        inArray(run.status, query.statuses),
        lt(run.createdAt, query.before),
        query.startedBefore && lt(run.startedAt, query.startedBefore),
        after && or(gt(run.createdAt, after.createdAt), and(eq(run.createdAt, after.createdAt), gt(run.id, after.id))),
      ),
    )
    .orderBy(asc(run.createdAt), asc(run.id))
    .limit(query.limit);
  return rows.map(toRecord);
}

/**
 * A run that stopped or failed and whose Room line nobody dismissed yet (#20). #1157: whether its model could not be
 * reached for a reason the runtime named, Agora's own auth with the provider.
 */
export type UndismissedRun = Pick<RunRecord, "id" | "agentId" | "triggerSeq" | "requestedBy" | "status" | "outcome"> & {
  providerAuthFailed: boolean;
};

/**
 * The runs that have a line in the Room: stopped at a limit or failed (#20), or cancelled before writing anything
 * (#37). A cancelled run that posted its partial text has the notice in its message, and no line.
 */
const hasRoomLine = () =>
  or(
    inArray(run.status, ["limit_reached", "failed"]),
    and(eq(run.status, "cancelled"), eq(run.outcome, "nothing_posted")),
  );

/**
 * #1158 (ADR-0071, amended): a run a person stopped or removed from the queue. It has no line of its own and is never
 * dismissed (`run_dismissed_status_check`); the Room's "Ana stopped Atlas." offers Try again until a run repeats it.
 */
export const STOPPED_BY_PERSON = ["stopped", "removed_from_queue"] as const;

const retry = alias(run, "retry");

/**
 * The runs of the Room with a line that nobody dismissed, and #1158 those a person stopped that no run repeats yet, in
 * the order they were asked for.
 */
export async function findUndismissedRuns(db: Db | Tx, auth: AuthContext, roomId: string): Promise<UndismissedRun[]> {
  const notRepeated = notExists(
    db
      .select({ id: retry.id })
      .from(retry)
      .where(and(eq(retry.workspaceId, run.workspaceId), eq(retry.retryOf, run.id))),
  );
  const rows = await db
    .select({ ...runColumns, modelFailureReason: run.modelFailureReason })
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        or(
          and(hasRoomLine(), isNull(run.dismissedAt)),
          and(eq(run.status, "cancelled"), inArray(run.outcome, [...STOPPED_BY_PERSON]), notRepeated),
        ),
      ),
    )
    .orderBy(asc(run.createdAt), asc(run.id));
  return rows.map(({ modelFailureReason, ...row }) => ({
    ...toRecord(row),
    providerAuthFailed: modelFailureReason !== null,
  }));
}

/** ADR-0126: which of `runIds`, in the caller's workspace, had their Room line dismissed or were tried again. */
export async function findDismissedRunIds(db: Db | Tx, auth: AuthContext, runIds: string[]): Promise<Set<string>> {
  if (runIds.length === 0) return new Set();
  const rows = await db
    .select({ id: run.id })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), inArray(run.id, runIds), isNotNull(run.dismissedAt)));
  return new Set(rows.map((row) => row.id));
}

/**
 * Dismisses the Room line of a run of `roomId` that stopped, failed or was cancelled without text (#20, #37); false
 * when it is not one, or someone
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
        hasRoomLine(),
        isNull(run.dismissedAt),
      ),
    )
    .returning({ id: run.id });
  return rows.length > 0;
}

/**
 * #383: how many runs of each of `agentIds` wait queued in the Room. Read under the Room's lock, in the transaction of
 * the message that would add to them, so two messages at once cannot both take the last place.
 */
export async function countQueuedRuns(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentIds: string[],
): Promise<Map<string, number>> {
  if (agentIds.length === 0) return new Map();
  const rows = await tx
    .select({ agentId: run.agentId, queued: sql<number>`count(*)::int` })
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        inArray(run.agentId, agentIds),
        eq(run.status, "queued"),
      ),
    )
    .groupBy(run.agentId);
  return new Map(rows.map((row) => [row.agentId, row.queued]));
}

/** #383: how many runs work in the Room now. */
export async function countWorkingRuns(db: Db | Tx, auth: AuthContext, roomId: string): Promise<number> {
  const [row] = await db
    .select({ working: sql<number>`count(*)::int` })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.roomId, roomId), eq(run.status, "working")));
  return row?.working ?? 0;
}

/** #1369: whether the run is still queued, read in the caller's transaction. */
export async function isRunQueued(tx: Tx, auth: AuthContext, runId: string): Promise<boolean> {
  const [row] = await tx
    .select({ status: run.status })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)));
  return row?.status === "queued";
}

/**
 * #1369 (ADR-0164): how many runs of the workspace work now, holding until the transaction ends the workspace's lock of
 * its working places, so two runs starting at once count one after the other. A transaction-scoped advisory lock, taken
 * only here and always after the Room's: no path that holds it waits for a Room.
 */
export async function countWorkspaceWorkingRunsLocked(tx: Tx, auth: AuthContext): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`run_working:${auth.workspaceId}`}, 0))`);
  const [row] = await tx
    .select({ working: sql<number>`count(*)::int` })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.status, "working")));
  return row?.working ?? 0;
}

/** #417: read the working marks for the caller's active Rooms in one query. */
export async function findWorkingRoomIds(db: Db | Tx, auth: AuthContext, roomIds: string[]): Promise<Set<string>> {
  if (roomIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ roomId: run.roomId })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), inArray(run.roomId, roomIds), eq(run.status, "working")));
  return new Set(rows.map((row) => row.roomId));
}

/**
 * #385: the runs of the Room not finished (queued or working), for its activity board; the order they were asked for
 * is the caller's to read, from the seq of each one's queued event.
 */
export async function findUnfinishedRoomRuns(db: Db | Tx, auth: AuthContext, roomId: string): Promise<RunRecord[]> {
  const rows = await db
    .select(runColumns)
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        notInArray(run.status, ["done", "limit_reached", "failed", "cancelled"]),
      ),
    );
  return rows.map(toRecord);
}

/** #666: a run that posted a reply in the Room, with what the header of the reply shows of it. */
export type PostedRun = {
  id: string;
  agentId: string;
  triggerSeq: number;
  createdAt: Date;
  finishedAt: Date | null;
  steps: number;
};

/**
 * #666: the runs of `roomId` that posted a reply, done or cancelled with their partial text (#37), for each agent and
 * the message that asked it, among `asked`; the newest first, so a run repeated by "Try again" (#233) comes before the
 * one that failed.
 */
export async function findPostedRuns(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  asked: Array<{ agentId: string; triggerSeq: number }>,
): Promise<PostedRun[]> {
  if (asked.length === 0) return [];
  return db
    .select({
      id: run.id,
      agentId: run.agentId,
      triggerSeq: run.triggerSeq,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      steps: run.steps,
    })
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        or(eq(run.status, "done"), and(eq(run.status, "cancelled"), eq(run.outcome, "partial_posted"))),
        or(...asked.map((each) => and(eq(run.agentId, each.agentId), eq(run.triggerSeq, each.triggerSeq)))),
      ),
    )
    .orderBy(desc(run.createdAt), desc(run.id));
}

/** #667: what a run's tool call was, as recorded; never what was asked nor what came back. */
export type ToolCallRecord = {
  runId: string;
  kind: "search" | "operation" | "wait";
  toolId: string | null;
  operation: string | null;
  outcome: string;
};

// The database checks the kind (`run_tool_call_kind_check`); this only narrows its text.
const isToolCallKind = (kind: string): kind is ToolCallRecord["kind"] =>
  kind === "search" || kind === "operation" || kind === "wait";

/** #667: records one tool call of a run, after it ended. */
export async function insertToolCall(
  db: Db | Tx,
  auth: AuthContext,
  call: ToolCallRecord & { id: string; at: Date },
): Promise<void> {
  await db.insert(runToolCall).values({
    id: call.id,
    workspaceId: auth.workspaceId,
    runId: call.runId,
    kind: call.kind,
    toolId: call.toolId,
    operation: call.operation,
    outcome: call.outcome,
    createdAt: call.at,
  });
}

/** #667: the tool calls of the runs `runIds`, in the order they were recorded. */
export async function listToolCalls(db: Db | Tx, auth: AuthContext, runIds: string[]): Promise<ToolCallRecord[]> {
  if (runIds.length === 0) return [];
  const rows = await db
    .select({
      runId: runToolCall.runId,
      kind: runToolCall.kind,
      toolId: runToolCall.toolId,
      operation: runToolCall.operation,
      outcome: runToolCall.outcome,
    })
    .from(runToolCall)
    .where(and(inWorkspace(runToolCall.workspaceId, auth), inArray(runToolCall.runId, runIds)))
    .orderBy(asc(runToolCall.position));
  return rows.flatMap((row) => (isToolCallKind(row.kind) ? [{ ...row, kind: row.kind }] : []));
}

/** #799: operational metrics include personal runs, with ids and numeric usage only, never Room names/content. */
export async function findRunReport(db: Db, auth: AuthContext, runId: string) {
  const [row] = await db
    .select({
      status: run.status,
      outcome: run.outcome,
      model: agentVersion.model,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      activeMs: run.activeMs,
      steps: run.steps,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      costMicroUsd: run.costMicroUsd,
    })
    .from(run)
    .innerJoin(
      agentVersion,
      and(eq(agentVersion.workspaceId, run.workspaceId), eq(agentVersion.id, run.agentVersionId)),
    )
    .where(and(inWorkspace(run.workspaceId, auth), eq(run.id, runId)))
    .limit(1);
  return row && { ...row, status: asStatus(row.status), outcome: asOutcome(row.outcome) };
}

/** The operational daily cost, including personal runs; separate from the Owner's visible totals (ADR-0086). */
export async function sumRunCost(db: Db, auth: AuthContext, window: { from: Date; to: Date }): Promise<number> {
  const rows = await db
    .select({ cost: sql<number>`coalesce(sum(${run.costMicroUsd}), 0)`.mapWith(Number) })
    .from(run)
    .where(and(inWorkspace(run.workspaceId, auth), gte(run.createdAt, window.from), lt(run.createdAt, window.to)));
  return rows.reduce((total, row) => total + row.cost, 0);
}

/** #1414 (ADR-0174): a Run answered with a post in its Room, and the message that asked for it. */
type AnsweredRunRow = {
  id: string;
  roomId: string;
  triggerSeq: number;
  requestedBy: string;
  createdAt: Date;
  finishedAt: Date;
};

/**
 * #1414 (ADR-0174): a page of the workspace's Runs asked up to `asOf` that ended with a post (`done`, `posted`), not
 * counting a retry of another Run (`retry_of`), oldest first, after the Run `after` and at most `limit`: the facts of the
 * first value and of "activated". Who wrote the trigger is the Room's to say, so the caller pages on until it has them.
 */
export async function listAnsweredRuns(
  db: Db | Tx,
  scope: WorkspaceScope,
  input: { asOf: Date; limit: number; after?: { createdAt: Date; id: string } | undefined },
): Promise<AnsweredRunRow[]> {
  const after = input.after;
  const rows = await db
    .select({
      id: run.id,
      roomId: run.roomId,
      triggerSeq: run.triggerSeq,
      requestedBy: run.requestedBy,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    })
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, scope),
        eq(run.status, "done"),
        eq(run.outcome, "posted"),
        isNull(run.retryOf),
        lte(run.createdAt, input.asOf),
        after && or(gt(run.createdAt, after.createdAt), and(eq(run.createdAt, after.createdAt), gt(run.id, after.id))),
      ),
    )
    .orderBy(asc(run.createdAt), asc(run.id))
    .limit(input.limit);
  // `run_finished_at_check`: a run that is done has its end.
  return rows.map((row) => ({ ...row, finishedAt: row.finishedAt ?? row.createdAt }));
}

/** Launch pack: whether the person asked an agent something, in a Room or a conversation, for "Ask an agent". */
export async function hasRequestedRun(db: Db | Tx, auth: AuthContext): Promise<boolean> {
  const n = await db.$count(run, and(inWorkspace(run.workspaceId, auth), eq(run.requestedBy, auth.userId)));
  return n > 0;
}

/** The status a run of the run machine is in (the check constraint on `run.status` allows only these). */
const RUN_STATUSES = [
  "queued",
  "working",
  "awaiting_approval",
  "done",
  "limit_reached",
  "failed",
  "cancelled",
] as const;
export type RunStatusValue = (typeof RUN_STATUSES)[number];
const asRunStatus = (status: string): RunStatusValue => {
  const known = RUN_STATUSES.find((value) => value === status);
  if (!known) throw new Error(`run.status has an unknown value: ${status}`);
  return known;
};

/**
 * ADR-0123: the run each `(roomId, triggerSeq)` request asked of `agentId`, by `${roomId}:${triggerSeq}`: what a
 * Routine's firings show of the run they asked for. A request whose run was refused or not written yet is left out.
 */
export async function findRunsOfRequests(
  db: Db | Tx,
  auth: Pick<AuthContext, "workspaceId">,
  requests: Array<{ roomId: string; triggerSeq: number; agentId: string }>,
): Promise<Map<string, { id: string; status: RunStatusValue }>> {
  if (requests.length === 0) return new Map();
  const rows = await db
    .select({ id: run.id, roomId: run.roomId, triggerSeq: run.triggerSeq, agentId: run.agentId, status: run.status })
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        or(
          ...requests.map((request) =>
            and(
              eq(run.roomId, request.roomId),
              eq(run.triggerSeq, request.triggerSeq),
              eq(run.agentId, request.agentId),
            ),
          ),
        ),
      ),
    );
  return new Map(
    rows.map((row) => [`${row.roomId}:${row.triggerSeq}`, { id: row.id, status: asRunStatus(row.status) }]),
  );
}

/**
 * #1411 (ADR-0171): marks the person as welcomed into the Room by `runId`, in the transaction that writes the run, under
 * the Room's lock; `false` when they already were (the unique index of `run_welcome`).
 */
export async function insertRunWelcome(
  tx: Tx,
  auth: WorkspaceScope,
  values: { id: string; roomId: string; userId: string; runId: string; firstTask: string | null; createdAt: Date },
): Promise<boolean> {
  const rows = await tx
    .insert(runWelcome)
    .values({ ...values, workspaceId: auth.workspaceId })
    .onConflictDoNothing()
    .returning({ id: runWelcome.id });
  return rows.length > 0;
}

/** #1411 (ADR-0171): whether the person was already welcomed into the Room. */
export async function isWelcomed(db: Db | Tx, auth: WorkspaceScope, roomId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: runWelcome.id })
    .from(runWelcome)
    .where(
      and(inWorkspace(runWelcome.workspaceId, auth), eq(runWelcome.roomId, roomId), eq(runWelcome.userId, userId)),
    );
  return row !== undefined;
}

/** #1411 (ADR-0171): the run a welcome mark was written with; a "Try again" of it shares its Room, trigger and agent. */
const welcomed = alias(run, "welcomed");

/**
 * #1411 (ADR-0171): the welcome `run` is, who it greets and the first task it suggests; none for any other run. A
 * "Try again", and a "Try again" of that, answers the same entry with the same agent (`retryRun`), so the whole chain
 * is found by the Room, the trigger and the agent of the run the mark was written with.
 */
export async function findRunWelcome(
  db: Db | Tx,
  auth: WorkspaceScope,
  of: { roomId: string; triggerSeq: number; agentId: string },
): Promise<{ userId: string; firstTask: string | null } | undefined> {
  const [row] = await db
    .select({ userId: runWelcome.userId, firstTask: runWelcome.firstTask })
    .from(runWelcome)
    .innerJoin(welcomed, and(eq(welcomed.workspaceId, runWelcome.workspaceId), eq(welcomed.id, runWelcome.runId)))
    .where(
      and(
        inWorkspace(runWelcome.workspaceId, auth),
        eq(runWelcome.roomId, of.roomId),
        eq(welcomed.triggerSeq, of.triggerSeq),
        eq(welcomed.agentId, of.agentId),
      ),
    );
  return row;
}
