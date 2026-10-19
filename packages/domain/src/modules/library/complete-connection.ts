import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { OAuthProvider } from "../../ports/connection-credentials.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { consumeOAuthState, insertSourceConnection } from "./connections.repo.ts";
import { logConnectionStep } from "./library-log.ts";
import { hashOAuthState, oauthRedirectUri } from "./oauth-state.ts";

/** What the provider sent back to the return address: the state, and a code or an error. */
export type ProviderReturn = { state: string; code?: string | undefined; error?: string | undefined };

export type CompleteConnectionError =
  | { code: "oauth_state_invalid" }
  | { code: "oauth_denied" }
  | { code: "oauth_code_refused" }
  | { code: "provider_unavailable" }
  | { code: "forbidden" };

const NAMES: Record<OAuthProvider, string> = { notion: "Notion", google_drive: "Google Drive" };

/**
 * The return from the provider (#247). The state is taken first, by a conditional update: only the person who started
 * it, in the same workspace, once and within its deadline; anything else creates nothing. Then the vault exchanges the
 * code, outside any transaction, and keeps the tokens as the credential of a new Connection, which is recorded with who
 * connected it, when, and the account that authorized.
 */
export async function completeConnection(
  deps: Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials">,
  auth: AuthContext,
  input: ProviderReturn,
): Promise<Result<{ connectionId: string; provider: OAuthProvider }, CompleteConnectionError>> {
  const result = await complete(deps, auth, input);
  logConnectionStep(deps, auth, "returned", {
    outcome: result.ok ? "connected" : result.error.code,
    ...(result.ok ? result.value : {}),
  });
  return result;
}

async function complete(
  deps: Pick<Deps, "db" | "clock" | "webOrigin" | "connectionCredentials">,
  auth: AuthContext,
  input: ProviderReturn,
): Promise<Result<{ connectionId: string; provider: OAuthProvider }, CompleteConnectionError>> {
  const now = deps.clock.now();
  const taken = await deps.db.transaction(async (tx) => {
    // The workspace row first (ADR-0026), then the state; the role may have changed since the start.
    const role = await holdActiveRole(tx, auth, auth.userId);
    const provider = await consumeOAuthState(tx, auth, hashOAuthState(input.state), now);
    if (!provider) return err({ code: "oauth_state_invalid" as const });
    if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const });
    return ok(provider);
  });
  if (!taken.ok) return taken;
  const provider = taken.value;
  if (input.error !== undefined) return err({ code: "oauth_denied" });
  if (input.code === undefined) return err({ code: "oauth_code_refused" });

  const connectionId = uuidv7(now);
  const connected = await deps.connectionCredentials.connect({
    workspaceId: auth.workspaceId,
    connectionId,
    provider,
    code: input.code,
    redirectUri: oauthRedirectUri(deps.webOrigin),
  });
  if (!connected.ok) {
    return err({ code: connected.error.code === "code_refused" ? "oauth_code_refused" : "provider_unavailable" });
  }
  await deps.db.transaction((tx) =>
    insertSourceConnection(tx, auth, {
      id: connectionId,
      kind: provider,
      name: NAMES[provider],
      now,
      account: connected.value.account,
      credentialId: connected.value.credentialId,
    }),
  );
  return ok({ connectionId, provider });
}
