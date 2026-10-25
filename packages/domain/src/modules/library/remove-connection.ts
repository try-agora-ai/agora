import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { insertRemovalEntry } from "../rooms/index.ts";
import { lockConnectionForRemoval, markConnectionRemoved } from "./connections.repo.ts";
import { logRemoval, type SourceInUse, takeOutOfCollections } from "./source-removal.ts";

type RemoveConnectionError =
  | { code: "connection_not_found" }
  | { code: "forbidden" }
  | SourceInUse
  | { code: "source_unavailable" };

/**
 * #316: an Owner removes a Connection. In one transaction, under the workspace's row (ADR-0026), the Connection's and
 * the Collections' it feeds: unless a Collection linked to a Room uses it, the Connection is marked removed (ADR-0024),
 * the items that chose it too, and the log of audit gets the removal once. From that commit on, no Room's search
 * reaches it. Then, outside any lock, the Connectors stop its sync and take its data source out of the Core, and the
 * vault retires its credential. A removal whose second part failed answers `source_unavailable` and is finished by its
 * repetition, which finds the Connection removed and does only that part again.
 */
export async function removeConnection(
  deps: Pick<Deps, "db" | "clock" | "logger" | "librarySources" | "connectionCredentials">,
  auth: AuthContext,
  connectionId: string,
): Promise<Result<void, RemoveConnectionError>> {
  const now = deps.clock.now();
  const marked = await deps.db.transaction(async (tx) => {
    const role = await holdActiveRole(tx, auth, auth.userId);
    const found = role && (await lockConnectionForRemoval(tx, auth, connectionId));
    if (!role || !found) return err({ code: "connection_not_found" as const });
    if (!canManageLibrary({ role })) return err({ code: "forbidden" as const });
    if (found.removed) return ok(found);
    if (found.dataSourceId !== null) {
      const taken = await takeOutOfCollections(tx, auth, { dataSourceId: found.dataSourceId }, now);
      if (!taken.ok) return taken;
    }
    await markConnectionRemoved(tx, auth, connectionId, now);
    await insertRemovalEntry(tx, auth, { id: uuidv7(now), connectionId, createdAt: now });
    return ok(found);
  });
  if (!marked.ok) {
    logRemoval(
      deps,
      auth,
      { connectionId },
      marked.error.code === "connection_not_found" ? "not_found" : marked.error.code,
    );
    return marked;
  }
  const { dataSourceId, credentialId } = marked.value;
  // The Connectors first: retired before them, the credential would make the sync under way pause for a reconnection.
  const stopped =
    dataSourceId === null
      ? ok(undefined)
      : await deps.librarySources.removeConnection({ workspaceId: auth.workspaceId, connectionId, dataSourceId });
  const retired =
    stopped.ok && credentialId !== null
      ? await deps.connectionCredentials.retire({ workspaceId: auth.workspaceId, credentialId })
      : ok(undefined);
  if (!stopped.ok || !retired.ok) {
    logRemoval(deps, auth, { connectionId }, "source_unavailable");
    return err({ code: "source_unavailable" });
  }
  logRemoval(deps, auth, { connectionId }, "removed");
  return ok(undefined);
}
