import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findMembershipInWorkspace } from "./identity.repo.ts";

/** The signed-in person and, when the session has a workspace they still belong to, who acts in it. */
export type Viewer = {
  user: { id: string; name: string; email: string };
  auth: AuthContext | null;
};

/** Reads the session of a request. `null` means nobody is signed in, or the session expired or was ended. */
export async function resolveViewer(deps: Pick<Deps, "db" | "identity">, headers: Headers): Promise<Viewer | null> {
  const session = await deps.identity.readSession(headers);
  if (!session) return null;
  if (!session.activeWorkspaceId) return { user: session.user, auth: null };

  // The session only says which workspace it acts in; belonging to it is checked here, on every request.
  const membership = await findMembershipInWorkspace(deps.db, session.activeWorkspaceId, session.user.id);
  if (!membership) return { user: session.user, auth: null };
  return {
    user: session.user,
    auth: { userId: session.user.id, workspaceId: membership.workspaceId, role: membership.role },
  };
}
