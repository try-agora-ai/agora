import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { type ToolView, toolViews } from "./tool-view.ts";
import { lockToolRecord, setToolOperationAccess, type ToolAccess } from "./tools.repo.ts";

/** Rolls the transaction back when an operation named is not the Tool's, so none of the changes stays. */
class UnknownOperation extends Error {}

/**
 * An Owner classifies operations of a Tool (#382, P7): "Read" (`read`), which a run may call without asking, or
 * "Needs approval" (`write`). Only the operations named change; one the Tool does not have refuses them all.
 */
export async function classifyToolOperations(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { toolId: string; operations: Array<{ name: string; access: ToolAccess }> },
): Promise<Result<ToolView, { code: "tool_not_found" | "tool_operation_not_found" }>> {
  try {
    return await deps.db.transaction(async (tx) => {
      const role = await holdActiveRole(tx, auth, auth.userId);
      if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" as const });
      const record = await lockToolRecord(tx, auth, input.toolId);
      if (!record) return err({ code: "tool_not_found" as const });
      for (const change of input.operations) {
        if (!(await setToolOperationAccess(tx, auth, record.id, change))) throw new UnknownOperation();
      }
      const [view] = await toolViews(tx, auth, [record]);
      if (!view) throw new Error("a Tool changed has no view");
      return ok(view);
    });
  } catch (error) {
    if (error instanceof UnknownOperation) return err({ code: "tool_operation_not_found" });
    throw error;
  }
}
