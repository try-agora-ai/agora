import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findWorkspace, type WorkspaceView } from "./identity.repo.ts";

/** A workspace of another person reads as one that does not exist: its existence is not revealed. */
export async function getWorkspace(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  workspaceId: string,
): Promise<Result<WorkspaceView, { code: "workspace_not_found" }>> {
  const workspace = await findWorkspace(deps.db, auth, workspaceId);
  return workspace ? ok(workspace) : err({ code: "workspace_not_found" });
}
