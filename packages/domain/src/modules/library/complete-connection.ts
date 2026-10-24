import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { OAuthProvider } from "../../ports/connection-credentials.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import {
  consumeOAuthState,
  findSyncedConnection,
  insertSourceConnection,
  setReconnectedConnection,
} from "./connections.repo.ts";
import { askFullLoad } from "./full-load.ts";
import { logConnectionStep } from "./library-log.ts";
import { hashOAuthState, oauthRedirectUri } from "./oauth-state.ts";

/** What the provider sent back to the return address: the state, and a code or an error. */
export type ProviderReturn = { state: string; code?: string | undefined; error?: string | undefined };

type CompleteConnectionCode =
  | { code: "oauth_state_invalid" }
  | { code: "oauth_denied" }
  | { code: "oauth_code_refused" }
  | { code: "provider_unavailable" }
  | { code: "forbidden" }
  // #255: the Connection the state reconnects is gone, or Notion authorized another of its workspaces, whose account
  // the refusal names (#298).
  | { code: "connection_not_found" }
  | { code: "reconnect_other_workspace"; refused: { name: string | null; email: string | null } };

/** Why the return did not connect; a reconnection's refusal names its provider, so it is counted apart (#255). */
export type CompleteConnectionError = CompleteConnectionCode & { reconnect?: OAuthProvider };

const NAMES: Record<OAuthProvider, string> = { notion: "Notion", google_drive: "Google Drive" };

type Completed = Result<
  { connectionId: string; provider: OAuthProvider; reconnected: boolean },
  CompleteConnectionError
>;

type CompleteDeps = Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials" | "librarySources">;

/**
 * The return from the provider (#247). The state is taken first, by a conditional update: only the person who started
 * it, in the same workspace, once and within its deadline; anything else creates nothing. Then the vault exchanges the
 * code, outside any transaction, and keeps the tokens as the credential of a new Connection, which is recorded with who
 * connected it, when, and the account that authorized; or, for a state that names a Connection (#255), puts them in
 * that Connection's credential.
 */
export async function completeConnection(
  deps: CompleteDeps,
  auth: AuthContext,
  input: ProviderReturn,
): Promise<Completed> {
  const { result, provider, connectionId } = await complete(deps, auth, input);
  const outcome = result.ok ? (result.value.reconnected ? "reconnected" : "connected") : result.error.code;
  logConnectionStep(deps, auth, connectionId === undefined ? "returned" : "reconnect returned", {
    outcome,
    // Known once the state is taken, so a refusal after it is counted by provider too.
    ...(provider === undefined ? {} : { provider }),
    ...(result.ok ? { connectionId: result.value.connectionId } : connectionId === undefined ? {} : { connectionId }),
  });
  return result;
}

type Outcome = { result: Completed; provider?: OAuthProvider; connectionId?: string };

async function complete(deps: CompleteDeps, auth: AuthContext, input: ProviderReturn): Promise<Outcome> {
  const now = deps.clock.now();
  const taken = await deps.db.transaction(async (tx) => {
    // The workspace row first (ADR-0026), then the state; the role may have changed since the start.
    const role = await holdActiveRole(tx, auth, auth.userId);
    const state = await consumeOAuthState(tx, auth, hashOAuthState(input.state), now);
    if (!state) return err({ code: "oauth_state_invalid" as const });
    if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const, provider: state.provider });
    return ok(state);
  });
  if (!taken.ok) {
    const { code, ...known } = taken.error;
    return { result: err({ code }), ...known };
  }
  const { provider } = taken.value;
  const reconnecting = taken.value.connectionId ?? undefined;
  const known = { provider, ...(reconnecting === undefined ? {} : { connectionId: reconnecting }) };
  const asReconnect = reconnecting === undefined ? {} : { reconnect: provider };
  if (input.error !== undefined) return { result: err({ code: "oauth_denied", ...asReconnect }), ...known };
  if (input.code === undefined) return { result: err({ code: "oauth_code_refused", ...asReconnect }), ...known };
  if (reconnecting !== undefined) {
    const result = await reconnect(deps, auth, { provider, connectionId: reconnecting, code: input.code });
    return { result: result.ok ? result : err({ ...result.error, reconnect: provider }), ...known };
  }

  const connectionId = uuidv7(now);
  const connected = await deps.connectionCredentials.connect({
    workspaceId: auth.workspaceId,
    connectionId,
    provider,
    code: input.code,
    redirectUri: oauthRedirectUri(deps.webOrigin),
  });
  if (!connected.ok) {
    const code = connected.error.code === "code_refused" ? "oauth_code_refused" : "provider_unavailable";
    return { result: err({ code }), provider };
  }
  const { credentialId, account } = connected.value;
  const created = await deps.db.transaction(async (tx) => {
    // ADR-0026: the role read again under the workspace row, in the transaction that writes. The exchange took the
    // provider's time, and an Owner demoted meanwhile does not get the Connection.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageLibrary({ role })) return false;
    await insertSourceConnection(tx, auth, {
      id: connectionId,
      kind: provider,
      name: NAMES[provider],
      now,
      account,
      credentialId,
    });
    return true;
  });
  if (!created) {
    // The vault kept tokens for a Connection that will not exist: retired, so none is left behind (ADR-0024).
    const retired = await deps.connectionCredentials.retire({ workspaceId: auth.workspaceId, credentialId });
    if (!retired.ok) {
      deps.logger.warn("connection credential not retired", {
        workspaceId: toPublicId("workspace", auth.workspaceId),
        credentialId: toPublicId("credential", credentialId),
      });
    }
    return { result: err({ code: "forbidden" }), provider };
  }
  return { result: ok({ connectionId, provider, reconnected: false }), provider };
}

/**
 * #255, as Dust's `update` of a connector with a new connection: the vault exchanges the code and puts the tokens in
 * the Connection's credential, which keeps its id. Notion is reconnected only with the workspace it was connected to,
 * because the selection and the documents indexed are of that workspace; the vault refuses another before replacing
 * anything. Google Drive takes another account: the documents it no longer sees leave at the next cycle. Then the
 * Connection is recorded with who reconnected it, when, and the account, and the Connectors resume its cycles.
 */
async function reconnect(
  deps: CompleteDeps,
  auth: AuthContext,
  input: { provider: OAuthProvider; connectionId: string; code: string },
): Promise<Result<{ connectionId: string; provider: OAuthProvider; reconnected: true }, CompleteConnectionCode>> {
  const connection = await findSyncedConnection(deps.db, auth, input.connectionId);
  if (!connection || connection.provider !== input.provider) return err({ code: "connection_not_found" });
  const replaced = await deps.connectionCredentials.reconnect({
    workspaceId: auth.workspaceId,
    credentialId: connection.credentialId,
    provider: input.provider,
    code: input.code,
    redirectUri: oauthRedirectUri(deps.webOrigin),
    sameAccount: input.provider === "notion",
  });
  if (!replaced.ok) {
    switch (replaced.error.code) {
      case "account_mismatch":
        return err({
          code: "reconnect_other_workspace",
          refused: { name: replaced.error.account.name, email: replaced.error.account.email },
        });
      case "code_refused":
        return err({ code: "oauth_code_refused" });
      case "provider_unavailable":
        return err({ code: "provider_unavailable" });
      case "credential_not_found":
        return err({ code: "connection_not_found" });
      default:
        return assertNever(replaced.error);
    }
  }
  const now = deps.clock.now();
  const recorded = await deps.db.transaction(async (tx) => {
    // ADR-0026, as for a new Connection: the role read again under the workspace row, in the transaction that writes.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageLibrary({ role })) return "forbidden" as const;
    return (
      (await setReconnectedConnection(tx, auth, {
        id: connection.id,
        now,
        account: replaced.value.account,
        grant: replaced.value.grant,
      })) ?? ("superseded" as const)
    );
  });
  if (recorded === "forbidden") {
    // The tokens of a person demoted during the exchange are not read: the credential is marked invalid, renewed or
    // not, unless an Owner reconnected it again meanwhile, and the Connection waits for an Owner to reconnect it.
    const invalidated = await deps.connectionCredentials.invalidate({
      workspaceId: auth.workspaceId,
      credentialId: connection.credentialId,
      grant: replaced.value.grant,
    });
    if (!invalidated.ok) {
      deps.logger.warn("connection credential not invalidated", {
        workspaceId: toPublicId("workspace", auth.workspaceId),
        credentialId: toPublicId("credential", connection.credentialId),
      });
    }
    return err({ code: "forbidden" });
  }
  // A newer reconnection is recorded already: its tokens are the vault's, the row shows its account and person, and it
  // tells the Connectors itself.
  if (recorded === "superseded")
    return ok({ connectionId: connection.id, provider: input.provider, reconnected: true });
  // The credential works again; the Connectors leave "needs reconnecting" and resume its cycles from where they were,
  // or, for Google Drive with another account, load it again: what the old account read is not the new one's. The
  // load is a state of the row, not of this word: it stays pending until the Connectors take it, so a word lost, sent
  // twice, or computed while another reconnection was recorded asks for it again rather than never.
  const resumed = recorded.fullLoadPending
    ? await askFullLoad(deps, auth, { id: connection.id, grant: replaced.value.grant })
    : (await deps.librarySources.reconnected(auth.workspaceId, connection.id, false)).ok;
  if (!resumed) return err({ code: "provider_unavailable" });
  return ok({ connectionId: connection.id, provider: input.provider, reconnected: true });
}

const assertNever = (value: never): never => {
  throw new Error(`Unhandled reconnection error: ${JSON.stringify(value)}`);
};
