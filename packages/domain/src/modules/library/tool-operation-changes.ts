import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { findToolRecord, listToolOperationChangeRecords, type ToolOperationChangeRecord } from "./tools.repo.ts";

/** #1407: how many of a Tool's latest changes its page shows. */
const SHOWN_CHANGES = 50;

/**
 * #1407: the changes the daily refresh made to a Tool's list, the most recent first, for whoever manages the Tools.
 * Anyone else gets the same answer as for a Tool that does not exist, as `getTool` gives it.
 */
export async function listToolOperationChanges(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  toolId: string,
): Promise<Result<ToolOperationChangeRecord[], { code: "tool_not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" });
  if (!(await findToolRecord(deps.db, auth, toolId))) return err({ code: "tool_not_found" });
  return ok(await listToolOperationChangeRecords(deps.db, auth, toolId, SHOWN_CHANGES));
}
