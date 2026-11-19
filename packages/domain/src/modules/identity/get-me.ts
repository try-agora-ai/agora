import type { Deps } from "../../deps.ts";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { findWorkspace, type WorkspaceView } from "./identity.repo.ts";
import { findPhotoVersions } from "./person-photo.repo.ts";
import type { Viewer } from "./resolve-viewer.ts";

export type Me = {
  /** ADR-0137: `photoVersion`, the version of the person's own provider photo; `null` without one or a workspace. */
  user: Viewer["user"] & { photoVersion: string | null };
  /** `null` on the first access, before the person creates a workspace. */
  workspace: (WorkspaceView & { role: WorkspaceRole }) | null;
};

export async function getMe(deps: Pick<Deps, "db">, viewer: Viewer): Promise<Me> {
  // The photo is served within a workspace (ADR-0137): before one, the person sees their initials.
  if (!viewer.auth) return { user: { ...viewer.user, photoVersion: null }, workspace: null };
  const workspace = await findWorkspace(deps.db, viewer.auth, viewer.auth.workspaceId);
  // The membership was just checked, and workspace_member points to workspace with a foreign key.
  if (!workspace) throw new Error("The session's workspace disappeared after its membership was checked");
  const photos = await findPhotoVersions(deps.db, viewer.auth, [viewer.user.id]);
  return {
    user: { ...viewer.user, photoVersion: photos.get(viewer.user.id) ?? null },
    workspace: { ...workspace, role: viewer.auth.role },
  };
}
