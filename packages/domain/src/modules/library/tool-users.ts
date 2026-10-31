import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { findToolRecord, listToolUsers as listUsersOfTool } from "./tools.repo.ts";

/**
 * #429: a Tool's "Used by", the agents whose current version has it, for whoever manages the Tools. Anyone else gets
 * the same answer as for a Tool that does not exist, as `getTool` gives it.
 */
export async function listToolUsers(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  toolId: string,
): Promise<Result<Array<{ id: string; name: string; archived: boolean }>, { code: "tool_not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" });
  if (!(await findToolRecord(deps.db, auth, toolId))) return err({ code: "tool_not_found" });
  return ok(await listUsersOfTool(deps.db, auth, toolId));
}
