import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import { type ToolView, toolViews } from "./tool-view.ts";
import { lockToolRecord, setToolAudience } from "./tools.repo.ts";

/**
 * An Owner changes who a Tool is for (#382, P6): the whole workspace (`null`) or one of its Collections, held so it is
 * not removed meanwhile. A Collection of another workspace is not found, as one that does not exist.
 */
export async function changeToolAudience(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { toolId: string; audienceCollectionId: string | null },
): Promise<Result<ToolView, { code: "tool_not_found" | "audience_not_found" }>> {
  return deps.db.transaction(async (tx) => {
    // ADR-0026: the workspace row, then the Tool's, then the Collection's.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" as const });
    const record = await lockToolRecord(tx, auth, input.toolId);
    if (!record) return err({ code: "tool_not_found" as const });
    const audience = input.audienceCollectionId;
    if (audience !== null && !(await holdCollectionRecord(tx, auth, audience))) {
      return err({ code: "audience_not_found" as const });
    }
    await setToolAudience(tx, auth, record.id, audience);
    const [view] = await toolViews(tx, auth, [{ ...record, audienceCollectionId: audience }]);
    if (!view) throw new Error("a Tool changed has no view");
    return ok(view);
  });
}
