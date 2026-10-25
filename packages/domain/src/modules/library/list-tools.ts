import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { type ToolView, toolViews } from "./tool-view.ts";
import { listToolRecords } from "./tools.repo.ts";

/** The active Tools of the workspace, the oldest first, for whoever manages them (#382). */
export async function listTools(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<ToolView[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "forbidden" });
  return ok(await toolViews(deps.db, auth, await listToolRecords(deps.db, auth)));
}
