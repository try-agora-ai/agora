import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findSyncedConnection, insertOAuthState } from "./connections.repo.ts";
import { logConnectionStep } from "./library-log.ts";
import { newOAuthState, OAUTH_STATE_TTL_MS, oauthRedirectUri } from "./oauth-state.ts";

/**
 * An Owner starts reconnecting a Connection to Notion or Google Drive (#255), as Dust does: the same OAuth flow as
 * connecting (#247), with a state of single use that names the Connection, so the return replaces its credential's
 * tokens instead of creating a Connection. `forbidden` before the Connection is looked for, so a member learns nothing
 * of it; `connection_not_found` for one of another workspace, removed, or of the files.
 */
export async function startReconnection(
  deps: Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials">,
  auth: AuthContext,
  input: { connectionId: string },
): Promise<
  Result<
    { authorizationUrl: string },
    { code: "forbidden" } | { code: "connection_not_found" } | { code: "provider_unavailable" }
  >
> {
  const now = deps.clock.now();
  const { state, stateHash } = newOAuthState();
  const kept = await deps.db.transaction(async (tx) => {
    // The role as it is now, under the workspace row (ADR-0026): the session's may be from before a demotion.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const });
    const connection = await findSyncedConnection(tx, auth, input.connectionId);
    if (!connection) return err({ code: "connection_not_found" as const });
    await insertOAuthState(tx, auth, {
      id: uuidv7(now),
      provider: connection.provider,
      stateHash,
      now,
      expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS),
      connectionId: connection.id,
    });
    return ok(connection.provider);
  });
  logConnectionStep(deps, auth, "reconnect started", {
    outcome: kept.ok ? "ok" : kept.error.code,
    connectionId: input.connectionId,
    ...(kept.ok ? { provider: kept.value } : {}),
  });
  if (!kept.ok) return kept;
  const authorized = await deps.connectionCredentials.authorizationUrl({
    provider: kept.value,
    state,
    redirectUri: oauthRedirectUri(deps.webOrigin),
  });
  // The state stays unused and expires; the Owner starts again.
  if (!authorized.ok) return authorized;
  return ok({ authorizationUrl: authorized.value });
}
