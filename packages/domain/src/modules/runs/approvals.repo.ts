import { and, asc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { approval, run } from "./runs.schema.ts";

// #386: the approvals of the runs' writes (ADR-0066). Each change of state is a transition, `UPDATE … WHERE … RETURNING`
// (skill `arquitetura`): two people deciding at once, or a decision racing the expiry, move it once.

type ApprovalStatus = "pending" | "approved" | "declined" | "expired" | "cancelled";
export type ActionState = "executing" | "executed" | "failed" | "interrupted" | "not_allowed";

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
  actionStatus: ActionState | null;
};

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
  actionStatus: approval.actionStatus,
};

const STATUSES: readonly ApprovalStatus[] = ["pending", "approved", "declined", "expired", "cancelled"];
const ACTION_STATES: readonly ActionState[] = ["executing", "executed", "failed", "interrupted", "not_allowed"];

function toRecord(
  row: Omit<ApprovalRecord, "status" | "actionStatus"> & { status: string; actionStatus: string | null },
): ApprovalRecord {
  // The check constraints allow only these.
  const status = STATUSES.find((each) => each === row.status);
  const actionStatus = row.actionStatus === null ? null : ACTION_STATES.find((each) => each === row.actionStatus);
  if (status === undefined || actionStatus === undefined)
    throw new Error("An approval has a state this code does not know");
  return { ...row, status, actionStatus };
}

/** Writes a pending approval; only `requestApproval` calls it, in the transaction of its `approval.requested`. */
export async function insertApproval(
  tx: Tx,
  auth: AuthContext,
  values: Omit<ApprovalRecord, "status" | "decidedBy" | "decidedAt" | "actionStatus">,
): Promise<void> {
  await tx.insert(approval).values({ ...values, workspaceId: auth.workspaceId, status: "pending" });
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

/** A person's decision, while it is pending and before `expires_at`; false when it is not (decided, expired). */
export async function markApprovalDecided(
  tx: Tx,
  auth: AuthContext,
  change: { approvalId: string; to: "approved" | "declined"; at: Date },
): Promise<boolean> {
  const rows = await tx
    .update(approval)
    .set({ status: change.to, decidedBy: auth.userId, decidedAt: change.at })
    .where(
      and(
        inWorkspace(approval.workspaceId, auth),
        eq(approval.id, change.approvalId),
        eq(approval.status, "pending"),
        gt(approval.expiresAt, change.at),
      ),
    )
    .returning({ id: approval.id });
  return rows.length > 0;
}

/** Nobody decided it in time; false when somebody did first. */
export async function markApprovalExpired(tx: Tx, auth: AuthContext, approvalId: string): Promise<boolean> {
  const rows = await tx
    .update(approval)
    .set({ status: "expired" })
    .where(and(inWorkspace(approval.workspaceId, auth), eq(approval.id, approvalId), eq(approval.status, "pending")))
    .returning({ id: approval.id });
  return rows.length > 0;
}

/**
 * The approved action moves to `to`: from no state yet (`from: null`) to `executing` or `not_allowed`, or from
 * `executing` to how it ended; false when it is not in `from`, so the operation is called once.
 */
export async function moveAction(
  tx: Tx,
  auth: AuthContext,
  change: { approvalId: string; from: Array<"executing" | null>; to: ActionState },
): Promise<boolean> {
  const states = change.from.filter((each) => each !== null);
  const rows = await tx
    .update(approval)
    .set({ actionStatus: change.to })
    .where(
      and(
        inWorkspace(approval.workspaceId, auth),
        eq(approval.id, change.approvalId),
        eq(approval.status, "approved"),
        or(
          change.from.includes(null) ? isNull(approval.actionStatus) : undefined,
          states.length > 0 ? inArray(approval.actionStatus, states) : undefined,
        ),
      ),
    )
    .returning({ id: approval.id });
  return rows.length > 0;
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
        isNull(approval.actionStatus),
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
