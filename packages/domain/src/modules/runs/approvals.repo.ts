import { and, asc, count, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { approval, run } from "./runs.schema.ts";

// #386: the approvals of the runs' writes (ADR-0069). An approval is one state machine, in one column, and
// `transitionApproval` is its only writer after the insert: each move is one compare-and-set, `UPDATE … WHERE status IN
// (from) RETURNING` (skill `arquitetura`), so of two moves from the same state one wins, and the other reads, in its
// transaction, the state that won.

/**
 * `pending` until a person decides it (`approved`, `declined`) or its time runs out (`expired`); an approved one goes
 * `executing` while its operation is called, once, then `executed` or `failed`; `not_allowed` when the Room no longer
 * allowed it and nothing was called; `interrupted` when its execution stopped before it ended.
 */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "declined"
  | "expired"
  | "cancelled"
  | "executing"
  | "executed"
  | "failed"
  | "interrupted"
  | "not_allowed";

/** The moves of the machine: anything else is a bug, and throws before the database is asked. */
const TRANSITIONS: Readonly<Record<ApprovalStatus, readonly ApprovalStatus[]>> = {
  // #387 cancels a pending one with its run.
  pending: ["approved", "declined", "expired", "cancelled"],
  approved: ["executing", "not_allowed", "interrupted"],
  executing: ["executed", "failed", "interrupted"],
  declined: [],
  expired: [],
  cancelled: [],
  executed: [],
  failed: [],
  interrupted: [],
  not_allowed: [],
};

export type ApprovalRecord = {
  id: string;
  roomId: string;
  runId: string;
  park: number;
  toolId: string;
  operation: string;
  argsHash: string;
  status: ApprovalStatus;
  createdAt: Date;
  expiresAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  /** #626: a decision on a write, or the account of who asked, which their connecting approves. */
  kind: ApprovalKind;
  /** Launch pack: why the person declined it, when they said. */
  declineReason: string | null;
  /** Launch pack (ADR-0119): the standing rule that approved it; `decidedBy` is who made the rule. */
  ruleId: string | null;
  /** #1407: the revision of the operation the request was written under; an "Always allow" holds for it alone. */
  operationRevisionId: string | null;
  /** ADR-0168: the agent's "Read and write" level approved it; `decidedBy` is the Owner who set the level. */
  byLevel: boolean;
};

type ApprovalKind = "write" | "account";

const columns = {
  id: approval.id,
  roomId: approval.roomId,
  runId: approval.runId,
  park: approval.park,
  toolId: approval.toolId,
  operation: approval.operation,
  argsHash: approval.argsHash,
  status: approval.status,
  createdAt: approval.createdAt,
  expiresAt: approval.expiresAt,
  decidedBy: approval.decidedBy,
  decidedAt: approval.decidedAt,
  kind: approval.kind,
  declineReason: approval.declineReason,
  ruleId: approval.ruleId,
  operationRevisionId: approval.operationRevisionId,
  byLevel: approval.byLevel,
};

const isStatus = (value: string): value is ApprovalStatus => Object.hasOwn(TRANSITIONS, value);

function toRecord(row: Omit<ApprovalRecord, "status"> & { status: string }): ApprovalRecord {
  // The check constraints allow only these; the kind's is typed by its column (#626).
  const { status } = row;
  if (!isStatus(status)) throw new Error("An approval has a state this code does not know");
  return { ...row, status };
}

/**
 * Writes a pending approval; only `requestApproval` calls it, in the transaction of its `approval.requested`. ADR-0119:
 * one a standing rule approves is written `approved` at once, decided by the rule's creator at the request's time.
 */
export async function insertApproval(
  tx: Tx,
  auth: AuthContext,
  values: Omit<ApprovalRecord, "status" | "decidedBy" | "decidedAt" | "declineReason" | "ruleId" | "byLevel">,
  byRule?: { ruleId: string; createdBy: string },
  /** ADR-0168: the agent's "Read and write" level approved it, in the name of the Owner who set it; no rule. */
  byLevel?: { grantedBy: string },
): Promise<void> {
  await tx.insert(approval).values({
    ...values,
    workspaceId: auth.workspaceId,
    ...(byRule
      ? { status: "approved", decidedBy: byRule.createdBy, decidedAt: values.createdAt, ruleId: byRule.ruleId }
      : byLevel
        ? { status: "approved", decidedBy: byLevel.grantedBy, decidedAt: values.createdAt, byLevel: true }
        : { status: "pending" }),
  });
}

export async function findApproval(
  db: Db | Tx,
  auth: AuthContext,
  approvalId: string,
): Promise<ApprovalRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(approval)
    .where(and(inWorkspace(approval.workspaceId, auth), eq(approval.id, approvalId)))
    .limit(1);
  return row && toRecord(row);
}

/** The approval of the run's wait number `park`, when it asked for one. */
export async function findApprovalOfPark(
  db: Db | Tx,
  auth: AuthContext,
  runId: string,
  park: number,
): Promise<ApprovalRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(approval)
    .where(and(inWorkspace(approval.workspaceId, auth), eq(approval.runId, runId), eq(approval.park, park)))
    .limit(1);
  return row && toRecord(row);
}

/** #387: every approval the run asked for, in the order of its waits. */
export async function findRunApprovals(db: Db | Tx, auth: AuthContext, runId: string): Promise<ApprovalRecord[]> {
  const rows = await db
    .select(columns)
    .from(approval)
    .where(and(inWorkspace(approval.workspaceId, auth), eq(approval.runId, runId)))
    .orderBy(asc(approval.park));
  return rows.map(toRecord);
}

/**
 * #388: how many approvals of a write wait for a decision in each of `roomIds`, not the requests for an account (#626);
 * a Room with none is left out. Counts the state,
 * not the time: one past its time is pending until the run's timer expires it, and the Room is told then.
 */
export async function countPendingApprovals(
  db: Db | Tx,
  auth: AuthContext,
  roomIds: string[],
): Promise<Map<string, number>> {
  if (roomIds.length === 0) return new Map();
  const rows = await db
    .select({ roomId: approval.roomId, pending: count() })
    .from(approval)
    .where(
      and(
        inWorkspace(approval.workspaceId, auth),
        inArray(approval.roomId, roomIds),
        eq(approval.status, "pending"),
        // #626: a request for the requester's own account is no decision for the Room's members.
        eq(approval.kind, "write"),
      ),
    )
    .groupBy(approval.roomId);
  return new Map(rows.map((row) => [row.roomId, row.pending]));
}

/**
 * ADR-0126: the approvals still pending in `roomIds`, with the run each waits in: who asked for it and its agent. The
 * soonest to expire first. Read for the person's "Waiting on you"; who may decide each is the policy's.
 */
export async function listPendingApprovalsIn(
  db: Db | Tx,
  auth: AuthContext,
  roomIds: string[],
): Promise<
  Array<{
    id: string;
    roomId: string;
    runId: string;
    agentId: string;
    requestedBy: string;
    toolId: string;
    operation: string;
    kind: "write" | "account";
    createdAt: Date;
    expiresAt: Date;
  }>
> {
  if (roomIds.length === 0) return [];
  const rows = await db
    .select({
      id: approval.id,
      roomId: approval.roomId,
      runId: approval.runId,
      agentId: run.agentId,
      requestedBy: run.requestedBy,
      toolId: approval.toolId,
      operation: approval.operation,
      kind: approval.kind,
      createdAt: approval.createdAt,
      expiresAt: approval.expiresAt,
    })
    .from(approval)
    .innerJoin(run, and(eq(run.id, approval.runId), eq(run.workspaceId, approval.workspaceId)))
    .where(
      and(inWorkspace(approval.workspaceId, auth), inArray(approval.roomId, roomIds), eq(approval.status, "pending")),
    )
    .orderBy(asc(approval.expiresAt), asc(approval.id));
  return rows.map((row) => ({ ...row, kind: row.kind === "account" ? "account" : "write" }));
}

type Transition =
  | { approvalId: string; from: "pending"; to: "approved" | "declined"; at: Date; reason?: string | undefined }
  | {
      approvalId: string;
      from: ApprovalStatus | readonly ApprovalStatus[];
      to: Exclude<ApprovalStatus, "approved" | "declined">;
    };

/** Whether this call moved the approval, and the approval as the database has it after the call, either way. */
type Transitioned = { moved: boolean; approval: ApprovalRecord };

/**
 * Moves the approval to `to`, when it is in `from` (one state, or any of several, by the same `UPDATE`): `moved`, with
 * the row it returned; or, when another move came first, the row read again in `tx` once that move committed (`FOR
 * SHARE` waits for one still under way), so the caller tells the state that won, never one it presumed. A person's
 * decision (`approved`, `declined`) is recorded as `auth`'s, at `at`, and only before `expires_at`: the caller reads
 * `at` under the Room's lock, so a decision that waited on it past the approval's time decides nothing.
 */
export async function transitionApproval(tx: Tx, auth: AuthContext, change: Transition): Promise<Transitioned> {
  const from: readonly ApprovalStatus[] = typeof change.from === "string" ? [change.from] : change.from;
  const refused = from.find((each) => !TRANSITIONS[each].includes(change.to));
  if (from.length === 0 || refused !== undefined) {
    throw new Error(`An approval cannot go from ${refused ?? "nothing"} to ${change.to}`);
  }
  const decided = "at" in change;
  // #387: the Room lock serializes this CAS with stopRun. The same UPDATE chooses interruption when the stop won;
  // an earlier read would let an approved action start after the database accepted the stop.
  const status =
    change.to === "executing" || change.to === "not_allowed"
      ? sql`case when exists (
          select 1 from ${run}
          where ${inWorkspace(run.workspaceId, auth)} and ${run.id} = ${approval.runId}
            and ${run.stoppedBy} is not null
        ) then 'interrupted' else ${change.to} end`
      : change.to;
  const [row] = await tx
    .update(approval)
    .set(
      decided
        ? {
            status: change.to,
            decidedBy: auth.userId,
            decidedAt: change.at,
            // Launch pack: only a decline keeps why (approval_decline_reason_check).
            ...(change.to === "declined" && change.reason ? { declineReason: change.reason } : {}),
          }
        : { status },
    )
    .where(
      and(
        inWorkspace(approval.workspaceId, auth),
        eq(approval.id, change.approvalId),
        inArray(approval.status, [...from]),
        decided ? gt(approval.expiresAt, change.at) : undefined,
      ),
    )
    .returning(columns);
  if (row) return { moved: true, approval: toRecord(row) };
  const [current] = await tx
    .select(columns)
    .from(approval)
    .where(and(inWorkspace(approval.workspaceId, auth), eq(approval.id, change.approvalId)))
    .for("share");
  if (!current) throw new Error("An approval to move was not found");
  return { moved: false, approval: toRecord(current) };
}

/** A decided approval whose run may not have heard of it, by ids only. */
export type UnheardDecision = { workspaceId: string; runId: string; approvalId: string; decidedAt: Date };

/**
 * #386: the approvals decided before `before` whose run still waits for them, of every workspace, the oldest first,
 * after `after`: the worker's sweep sends their decision again, without anyone acting in a workspace.
 */
export async function dangerouslyFindUnheardDecisionsAcrossWorkspaces(
  db: Db,
  query: { before: Date; after?: { decidedAt: Date; approvalId: string } | undefined; limit: number },
): Promise<UnheardDecision[]> {
  const { after } = query;
  const rows = await db
    .select({
      workspaceId: approval.workspaceId,
      runId: approval.runId,
      approvalId: approval.id,
      decidedAt: approval.decidedAt,
    })
    .from(approval)
    .innerJoin(run, and(eq(run.workspaceId, approval.workspaceId), eq(run.id, approval.runId)))
    .where(
      and(
        inArray(approval.status, ["approved", "declined"]),
        eq(run.status, "awaiting_approval"),
        lt(approval.decidedAt, query.before),
        after &&
          or(
            gt(approval.decidedAt, after.decidedAt),
            and(eq(approval.decidedAt, after.decidedAt), gt(approval.id, after.approvalId)),
          ),
      ),
    )
    .orderBy(asc(approval.decidedAt), asc(approval.id))
    .limit(query.limit);
  return rows.flatMap((row) => (row.decidedAt === null ? [] : [{ ...row, decidedAt: row.decidedAt }]));
}

/**
 * #626: the pending requests of the caller's own account on the Tool, in the runs they asked for and did not stop: what
 * their connecting approves, each with the run's agent. Only theirs: the run's requester is the caller. A stopped
 * run's request is cancelled with it (#387).
 */
export async function listPendingAccountRequests(
  db: Db | Tx,
  auth: AuthContext,
  toolId: string,
): Promise<Array<ApprovalRecord & { agentId: string }>> {
  const rows = await db
    .select({ ...columns, agentId: run.agentId })
    .from(approval)
    .innerJoin(run, and(eq(run.workspaceId, approval.workspaceId), eq(run.id, approval.runId)))
    .where(
      and(
        inWorkspace(approval.workspaceId, auth),
        eq(approval.toolId, toolId),
        eq(approval.kind, "account"),
        eq(approval.status, "pending"),
        eq(run.requestedBy, auth.userId),
        isNull(run.stoppedBy),
      ),
    );
  return rows.map(({ agentId, ...row }) => ({ ...toRecord(row), agentId }));
}

/**
 * ADR-0168: the Tool's writes that an agent's "Read and write" level ran without a person's approval, the most recent
 * first, with the agent of the run and who set the level.
 */
export async function listApprovalsByLevel(
  db: Db,
  auth: AuthContext,
  toolId: string,
  limit: number,
): Promise<
  Array<{
    id: string;
    runId: string;
    roomId: string;
    agentId: string;
    operation: string;
    status: string;
    grantedBy: string;
    createdAt: Date;
  }>
> {
  const rows = await db
    .select({
      id: approval.id,
      runId: approval.runId,
      roomId: approval.roomId,
      agentId: run.agentId,
      operation: approval.operation,
      status: approval.status,
      grantedBy: approval.decidedBy,
      createdAt: approval.createdAt,
    })
    .from(approval)
    .innerJoin(run, and(eq(run.workspaceId, approval.workspaceId), eq(run.id, approval.runId)))
    .where(and(inWorkspace(approval.workspaceId, auth), eq(approval.toolId, toolId), eq(approval.byLevel, true)))
    .orderBy(desc(approval.createdAt), desc(approval.id))
    .limit(limit);
  return rows.map(({ grantedBy, ...row }) => {
    // approval_decided_check: an approved one, and every state after it, has who decided it.
    if (grantedBy === null) throw new Error("An approval by level has nobody who decided it");
    return { ...row, grantedBy };
  });
}
