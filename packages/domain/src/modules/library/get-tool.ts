import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { type ToolView, toolViews } from "./tool-view.ts";
import { findToolRecord } from "./tools.repo.ts";

/**
 * One Tool of the workspace with its operations, for whoever manages the Tools (#382). Anyone else gets the same
 * answer as for a Tool that does not exist, so its existence is not revealed.
 */
export async function getTool(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { toolId: string },
): Promise<Result<ToolView, { code: "tool_not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" });
  const record = await findToolRecord(deps.db, auth, input.toolId);
  if (!record) return err({ code: "tool_not_found" });
  const [view] = await toolViews(deps.db, auth, [record]);
  if (!view) throw new Error("a Tool found has no view");
  return ok(view);
}
