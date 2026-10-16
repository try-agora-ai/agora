import type { WorkspaceRole } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";
import { testWorker } from "./worker.ts";

/**
 * Puts a signed-in person in a workspace with a role, writing the row directly: a test about something else needs
 * neither the invite nor its email; the session then acts in that workspace (`resolveViewer` finds the membership).
 */
export async function joinWorkspace(
  deps: Pick<ReturnType<typeof makeTestDeps>, "identity">,
  session: Headers,
  workspaceId: string,
  role: WorkspaceRole,
): Promise<void> {
  const current = await deps.identity.readSession(session);
  if (!current) throw new Error("joinWorkspace: the session is not signed in");
  await testWorker().db.$client.query(
    "insert into workspace_member (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)",
    [workspaceId, current.user.id, role],
  );
}
