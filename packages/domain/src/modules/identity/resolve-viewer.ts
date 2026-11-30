import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { IdentitySession } from "../../ports/identity-provider.ts";
import { dangerouslyFindMembershipOfUser, findMembershipInWorkspace } from "./identity.repo.ts";

/** The signed-in person and, when the session has a workspace they still belong to, who acts in it. */
export type Viewer = {
  user: IdentitySession["user"];
  auth: AuthContext | null;
  /** #1412 (ADR-0172): the session the request came with. */
  sessionId: string;
};

/** Reads the session of a request. `null` means nobody is signed in, or the session expired or was ended. */
export async function resolveViewer(deps: Pick<Deps, "db" | "identity">, headers: Headers): Promise<Viewer | null> {
  const session = await deps.identity.readSession(headers);
  if (!session) return null;
  // The session only says which workspace it acts in; belonging to it is checked here, on every request. A
  // session opened before the person had a workspace (they created it in another browser) says none: it acts in
  // the one the person belongs to now, instead of offering a first access that would be refused.
  const membership = session.activeWorkspaceId
    ? await findMembershipInWorkspace(deps.db, session.activeWorkspaceId, session.user.id)
    : await dangerouslyFindMembershipOfUser(deps.db, session.user.id);
  if (!membership) return { user: session.user, auth: null, sessionId: session.sessionId };
  return {
    user: session.user,
    sessionId: session.sessionId,
    auth: { userId: session.user.id, workspaceId: membership.workspaceId, role: membership.role },
  };
}
