import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { agent } from "../agents/index.ts";
import { operationInRevision, tool } from "../library/index.ts";
import { room } from "../rooms/index.ts";
import { approvalRule } from "./runs.schema.ts";

// Launch pack (ADR-0119): the standing "Always allow" rules of agents' writes. Only inserted, and revoked by a
// compare-and-set on `revoked_at`; never deleted (ADR-0024).

export type ApprovalRuleRecord = {
  id: string;
  agentId: string;
  toolId: string;
  operation: string;
  /** The Room it is for; `null` for every Room. */
  roomId: string | null;
  createdBy: string;
  createdAt: Date;
};

/**
 * #1407: a rule given for another revision of the operation than the one in force (its contract changed, or it left and
 * came back since), or with none known, no longer holds, no longer shows as active and no longer lets an action it
 * approved run.
 */
const holdsForContract = operationInRevision({
  workspaceId: approvalRule.workspaceId,
  toolId: approvalRule.toolId,
  operation: approvalRule.operation,
  revisionId: approvalRule.operationRevisionId,
});

const columns = {
  id: approvalRule.id,
  agentId: approvalRule.agentId,
  toolId: approvalRule.toolId,
  operation: approvalRule.operation,
  roomId: approvalRule.roomId,
  createdBy: approvalRule.createdBy,
  createdAt: approvalRule.createdAt,
};

/** `operationRevisionId` (#1407): the revision of the operation its approval was asked under. */
export async function insertApprovalRule(
  tx: Tx,
  auth: AuthContext,
  values: ApprovalRuleRecord & { operationRevisionId: string | null },
): Promise<void> {
  await tx.insert(approvalRule).values({ ...values, workspaceId: auth.workspaceId });
}

/**
 * The active rules that would approve the agent's `operation` of the Tool in the Room: the Room's own first, then those
 * for every Room, the oldest first in each, so the same request is always approved by the same rule.
 */
export async function findMatchingApprovalRules(
  db: Db | Tx,
  auth: Pick<AuthContext, "workspaceId">,
  match: { agentId: string; toolId: string; operation: string; roomId: string },
): Promise<ApprovalRuleRecord[]> {
  const rows = await db
    .select(columns)
    .from(approvalRule)
    .where(
      and(
        eq(approvalRule.workspaceId, auth.workspaceId),
        eq(approvalRule.agentId, match.agentId),
        eq(approvalRule.toolId, match.toolId),
        eq(approvalRule.operation, match.operation),
        isNull(approvalRule.revokedAt),
        holdsForContract,
        or(eq(approvalRule.roomId, match.roomId), isNull(approvalRule.roomId)),
      ),
    )
    .orderBy(approvalRule.createdAt, approvalRule.id);
  return [...rows.filter((row) => row.roomId !== null), ...rows.filter((row) => row.roomId === null)];
}

export async function findApprovalRule(
  db: Db | Tx,
  auth: AuthContext,
  ruleId: string,
): Promise<(ApprovalRuleRecord & { revoked: boolean; operationRevisionId: string | null }) | undefined> {
  const [row] = await db
    .select({
      ...columns,
      operationRevisionId: approvalRule.operationRevisionId,
      revokedAt: approvalRule.revokedAt,
      holds: sql<boolean>`${holdsForContract}`,
    })
    .from(approvalRule)
    .where(and(inWorkspace(approvalRule.workspaceId, auth), eq(approvalRule.id, ruleId)))
    .limit(1);
  if (!row) return undefined;
  const { revokedAt, holds, ...rule } = row;
  // #1407: a rule of an earlier revision of the operation counts as revoked, though its row was never revoked.
  return { ...rule, revoked: revokedAt !== null || !holds };
}

/** Revokes the rule when it is active; whether this call did. */
export async function revokeApprovalRuleRow(
  tx: Tx,
  auth: AuthContext,
  change: { ruleId: string; at: Date },
): Promise<boolean> {
  const rows = await tx
    .update(approvalRule)
    .set({ revokedAt: change.at, revokedBy: auth.userId })
    .where(
      and(
        inWorkspace(approvalRule.workspaceId, auth),
        eq(approvalRule.id, change.ruleId),
        isNull(approvalRule.revokedAt),
      ),
    )
    .returning({ id: approvalRule.id });
  return rows.length > 0;
}

export type ApprovalRuleRow = ApprovalRuleRecord & { agentName: string; toolName: string; roomName: string | null };

/** The active rules of the workspace, of one agent when given, the newest first, with the names they show. */
export async function listActiveApprovalRules(
  db: Db | Tx,
  auth: AuthContext,
  filter: { agentId?: string | undefined; createdBy?: string | undefined },
): Promise<ApprovalRuleRow[]> {
  return await db
    .select({ ...columns, agentName: agent.name, toolName: tool.name, roomName: room.name })
    .from(approvalRule)
    .innerJoin(agent, and(eq(agent.workspaceId, approvalRule.workspaceId), eq(agent.id, approvalRule.agentId)))
    .innerJoin(tool, and(eq(tool.workspaceId, approvalRule.workspaceId), eq(tool.id, approvalRule.toolId)))
    .leftJoin(room, and(eq(room.workspaceId, approvalRule.workspaceId), eq(room.id, approvalRule.roomId)))
    .where(
      and(
        inWorkspace(approvalRule.workspaceId, auth),
        isNull(approvalRule.revokedAt),
        holdsForContract,
        filter.agentId === undefined ? undefined : eq(approvalRule.agentId, filter.agentId),
        filter.createdBy === undefined ? undefined : eq(approvalRule.createdBy, filter.createdBy),
      ),
    )
    .orderBy(desc(approvalRule.createdAt), desc(approvalRule.id));
}
