import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { findActiveToolNames } from "../library/index.ts";
import { canManageTools } from "../policy/index.ts";
import { listApprovalsByLevel } from "./approvals.repo.ts";

/** The most recent writes the Tool's page shows. */
const LIMIT = 50;

/** ADR-0168: a write that ran without a person's approval, at an agent's "Read and write" level. */
export type UnapprovedWrite = {
  approvalId: string;
  runId: string;
  roomId: string;
  agentId: string;
  operation: string;
  /** Where the approval's action is: `approved` (waiting to run), `executing`, `executed`, `failed`… */
  status: string;
  grantedBy: string;
  createdAt: Date;
};

/**
 * ADR-0168: the audit of the Tool's writes that ran without a person's approval, for an Owner, who alone manages the
 * Tools (P5). Ids, the operation's name and the state; never the arguments, which only the Room's event holds.
 */
export async function listUnapprovedWrites(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  toolId: string,
): Promise<Result<UnapprovedWrite[], { code: "tool_not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" });
  if (!(await findActiveToolNames(deps.db, auth, [toolId])).has(toolId)) return err({ code: "tool_not_found" });
  const rows = await listApprovalsByLevel(deps.db, auth, toolId, LIMIT);
  return ok(rows.map(({ id, ...row }) => ({ approvalId: id, ...row })));
}
