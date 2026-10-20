import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { OAuthProvider } from "../../ports/connection-credentials.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { insertOAuthState } from "./connections.repo.ts";
import { logConnectionStep } from "./library-log.ts";
import { newOAuthState, OAUTH_STATE_TTL_MS, oauthRedirectUri } from "./oauth-state.ts";

/**
 * An Owner starts connecting Notion or Google Drive (#247): a state of single use is kept, by its hash, for this
 * person, workspace and provider, and the vault, which alone knows the client, gives the provider's address. The vault
 * is asked after the transaction: no call to another service holds the workspace row.
 */
export async function startConnection(
  deps: Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials">,
  auth: AuthContext,
  input: { provider: OAuthProvider },
): Promise<Result<{ authorizationUrl: string }, { code: "forbidden" } | { code: "provider_unavailable" }>> {
  const now = deps.clock.now();
  const { state, stateHash } = newOAuthState();
  const kept = await deps.db.transaction(async (tx) => {
    // The role as it is now, under the workspace row (ADR-0026): the session's may be from before a demotion.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const });
    await insertOAuthState(tx, auth, {
      id: uuidv7(now),
      provider: input.provider,
      stateHash,
      now,
      expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS),
    });
    return ok(undefined);
  });
  logConnectionStep(deps, auth, "started", { provider: input.provider, outcome: kept.ok ? "ok" : kept.error.code });
  if (!kept.ok) return kept;
  const authorized = await deps.connectionCredentials.authorizationUrl({
    provider: input.provider,
    state,
    redirectUri: oauthRedirectUri(deps.webOrigin),
  });
  // The state stays unused and expires; the Owner starts again.
  if (!authorized.ok) return authorized;
  return ok({ authorizationUrl: authorized.value });
}
