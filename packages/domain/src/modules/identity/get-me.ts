import type { Deps } from "../../deps.ts";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { findWorkspace, type WorkspaceView } from "./identity.repo.ts";
import type { Viewer } from "./resolve-viewer.ts";

export type Me = {
  user: Viewer["user"];
  /** `null` on the first access, before the person creates a workspace. */
  workspace: (WorkspaceView & { role: WorkspaceRole }) | null;
};

export async function getMe(deps: Pick<Deps, "db">, viewer: Viewer): Promise<Me> {
  if (!viewer.auth) return { user: viewer.user, workspace: null };
  const workspace = await findWorkspace(deps.db, viewer.auth, viewer.auth.workspaceId);
  // The membership was just checked, and workspace_member points to workspace with a foreign key.
  if (!workspace) throw new Error("The session's workspace disappeared after its membership was checked");
  return { user: viewer.user, workspace: { ...workspace, role: viewer.auth.role } };
}
