import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canRevokeApprovalRule } from "../policy/index.ts";
import { requireRoomAccess } from "../rooms/index.ts";
import { findApprovalRule, listActiveApprovalRules, revokeApprovalRuleRow } from "./approval-rules.repo.ts";

/** Launch pack (ADR-0117): a standing rule as its list shows it. */
export type ApprovalRuleView = {
  id: string;
  agent: { id: string; name: string };
  tool: { id: string; name: string };
  operation: string;
  /** The Room it is for, with its name only for who reads it; `null` for every Room. */
  room: { id: string; name: string | null } | null;
  createdBy: { id: string; name: string | null };
  createdAt: Date;
  canRevoke: boolean;
};

/**
 * ADR-0117: the active "Always allow" rules the person sees, of one agent when given: an Owner every rule of the
 * workspace, anyone else the ones they made (`canRevokeApprovalRule`, which also decides who sees one). A Room the
 * person does not read is named by nothing, so a rule does not reveal it.
 */
export async function listApprovalRules(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { agentId?: string | undefined },
): Promise<ApprovalRuleView[]> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (role === null) return [];
  const person = { userId: auth.userId, role };
  const rows = await listActiveApprovalRules(deps.db, auth, {
    agentId: input.agentId,
    ...(role === "owner" ? {} : { createdBy: auth.userId }),
  });
  const visible = rows.filter((row) => canRevokeApprovalRule(person, row));
  const people = await findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(visible.map((row) => row.createdBy))]);
  const readable = new Map<string, boolean>();
  for (const roomId of new Set(visible.flatMap((row) => (row.roomId === null ? [] : [row.roomId])))) {
    readable.set(roomId, (await requireRoomAccess(deps, { ...auth, role }, roomId)).ok);
  }
  return visible.map((row) => ({
    id: row.id,
    agent: { id: row.agentId, name: row.agentName },
    tool: { id: row.toolId, name: row.toolName },
    operation: row.operation,
    room: row.roomId === null ? null : { id: row.roomId, name: readable.get(row.roomId) ? row.roomName : null },
    createdBy: { id: row.createdBy, name: people.get(row.createdBy) ?? null },
    createdAt: row.createdAt,
    canRevoke: true,
  }));
}

/**
 * ADR-0117: who made the rule, or an Owner, revokes it; the next request of that write asks the Room again. A rule the
 * person may not revoke reads as one that does not exist; a rule already revoked, as revoked by this call.
 */
export async function revokeApprovalRule(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { ruleId: string },
): Promise<Result<void, { code: "approval_rule_not_found" }>> {
  return await deps.db.transaction(async (tx) => {
    const role = await findActiveRole(tx, auth, auth.userId);
    const rule = await findApprovalRule(tx, auth, input.ruleId);
    if (role === null || !rule || !canRevokeApprovalRule({ userId: auth.userId, role }, rule)) {
      return err({ code: "approval_rule_not_found" as const });
    }
    if (await revokeApprovalRuleRow(tx, auth, { ruleId: rule.id, at: deps.clock.now() })) {
      // ADR-0014: ids only.
      deps.logger.info("approval rule revoked", {
        ruleId: toPublicId("approvalRule", rule.id),
        userId: toPublicId("user", auth.userId),
      });
    }
    return ok(undefined);
  });
}
