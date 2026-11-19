// The vault of the Connections' credentials (ADR-0043): the only service that knows each provider's client secret.
// It builds the address where an Owner authorizes a source, exchanges the code the provider returns and keeps the
// tokens; the API never sees a token (#247). The implementation calls the vault over HTTP; no type of its contract
// appears here. Ids are bare (ADR-0013).

import type { Result } from "../platform/result.ts";

export type OAuthProvider = "notion" | "google_drive";

/**
 * #642 (ADR-0077): the client the catalog of Tools registered ahead of time with an MCP server's authorization server,
 * sent every time a Tool of the catalog is authorized; without it, the vault registers a dynamic client.
 */
export type CatalogClient = {
  clientId: string;
  clientSecret: string | null;
  tokenEndpointAuthMethod: "none" | "client_secret_basic" | "client_secret_post";
  issuer: string;
};

/** The account at the provider that authorized: a Notion workspace, a Google account. */
export type ConnectedAccount = { id: string; name: string | null; email: string | null };

export type ConnectionCredentials = {
  /**
   * The provider's authorization address, carrying `state` and coming back to `redirectUri`. `provider_unavailable`
   * when the vault could not be asked (#255), as in `connect`; rejects when it is not configured.
   */
  authorizationUrl(input: {
    provider: OAuthProvider;
    state: string;
    redirectUri: string;
  }): Promise<Result<string, { code: "provider_unavailable" }>>;
  /**
   * Exchanges `code` at the provider and keeps the tokens as the credential of the Connection. `code_refused` when the
   * provider does not take the code (used, expired, from another client), `provider_unavailable` when it or the vault
   * did not answer: nothing is kept in either case.
   */
  connect(input: {
    workspaceId: string;
    connectionId: string;
    provider: OAuthProvider;
    code: string;
    redirectUri: string;
  }): Promise<
    Result<{ credentialId: string; account: ConnectedAccount }, { code: "code_refused" | "provider_unavailable" }>
  >;
  /**
   * The reconnection (#255): exchanges `code` at the provider and puts the tokens and the account that granted them in
   * the Connection's credential, which stays the same and becomes active again. With `sameAccount`, an account other
   * than the credential's is refused with `account_mismatch`, which names it (#298), and the credential keeps its tokens. `code_refused` and
   * `provider_unavailable` as in `connect`; `credential_not_found` when the credential is gone. `grant` names the
   * authorization the tokens kept now came from: a renewal keeps it, and each reconnection takes the next one, so it is
   * what `invalidate` names and how the newer of two reconnections is told.
   */
  reconnect(input: {
    workspaceId: string;
    credentialId: string;
    provider: OAuthProvider;
    code: string;
    redirectUri: string;
    sameAccount: boolean;
  }): Promise<
    Result<
      { account: ConnectedAccount; grant: number },
      | { code: "account_mismatch"; account: ConnectedAccount }
      | { code: "code_refused" | "provider_unavailable" | "credential_not_found" }
    >
  >;
  /**
   * Marks the credential invalid while it still holds the tokens of `grant`, renewed or not, so the Connectors stop
   * reading them until an Owner reconnects; false when it was reconnected since. `vault_unavailable` when the vault could not be asked.
   */
  invalidate(input: {
    workspaceId: string;
    credentialId: string;
    grant: number;
  }): Promise<Result<boolean, { code: "vault_unavailable" }>>;
  /**
   * #382: keeps the token of a Tool's Connection as its credential, provider `mcp`: a token only, without a refresh
   * token or an end, under the account the Owner named. `vault_unavailable` when the vault could not be asked, and
   * nothing is kept.
   */
  storeToken(input: {
    workspaceId: string;
    connectionId: string;
    token: string;
    accountName: string;
  }): Promise<Result<{ credentialId: string }, { code: "vault_unavailable" }>>;
  /**
   * #382: puts a new token, and the account named with it, in a Tool's credential, which stays the same and becomes
   * active again, and returns the grant it holds then. Only while the credential still holds `grant`: otherwise
   * `credential_superseded`, which names the grant it holds, and nothing changes, so a write that reaches the vault
   * after a newer one, late behind the API's deadline, does not write over it. `credential_not_found` when it is gone;
   * `vault_unavailable` when the vault could not be asked, and the write may still land.
   */
  replaceToken(input: {
    workspaceId: string;
    credentialId: string;
    grant: number;
    token: string;
    accountName: string;
  }): Promise<
    Result<
      { grant: number },
      { code: "vault_unavailable" | "credential_not_found" } | { code: "credential_superseded"; grant: number }
    >
  >;
  /**
   * #642 (ADR-0077): the address where an Owner authorizes the vault at a Tool's remote MCP server, for the Connection
   * `connectionId`: the vault discovers the server's authorization server, registers a client or keeps `client`, and
   * keeps the PKCE verifier. `server_refused`: the server or an address its metadata names is not public `https`;
   * `registration_unavailable`: the server registers no client and none was given; `issuer_refused`: the vault refused
   * the catalog's `client`, most often because the server names another authorization server than its issuer, else
   * because the operator gave it wrong; `provider_unavailable`: the server, its authorization server or the vault did
   * not answer.
   */
  mcpAuthorizationUrl(input: {
    workspaceId: string;
    connectionId: string;
    serverUrl: string;
    state: string;
    redirectUri: string;
    client: CatalogClient | null;
  }): Promise<
    Result<string, { code: "server_refused" | "registration_unavailable" | "issuer_refused" | "provider_unavailable" }>
  >;
  /**
   * #642: exchanges the code of the authorization `state` started for `connectionId`, and keeps the tokens, with their
   * renewal, as the Connection's credential. `code_refused` when the code or the authorization is not taken (used,
   * expired), `provider_unavailable` as in `connect`: nothing is kept in either case.
   */
  mcpConnect(input: {
    workspaceId: string;
    connectionId: string;
    state: string;
    code: string;
    redirectUri: string;
    /** #624: the person whose own account the authorization was started for; absent for the workspace's. */
    userId?: string;
  }): Promise<Result<{ credentialId: string }, { code: "code_refused" | "provider_unavailable" }>>;
  /**
   * #624 (ADR-0077, D3): the address where the person `userId` authorizes their own account on the Connection of a
   * personal Tool, with the client of the workspace's connection and a new PKCE verifier. `not_connected` when the
   * Connection has no workspace connection by OAuth; `provider_unavailable` when the vault did not answer.
   */
  mcpPersonalAuthorizationUrl(input: {
    workspaceId: string;
    connectionId: string;
    userId: string;
    state: string;
    redirectUri: string;
  }): Promise<Result<string, { code: "not_connected" | "provider_unavailable" }>>;
  /**
   * #1166 (ADR-0133): starts a device code for the workspace's ChatGPT subscription, kept as the credential of the
   * Connection `connectionId` once the person approves it at the provider. What the screen shows; the provider's device
   * id stays in the vault. `provider_not_configured` when the vault has no client for it, `provider_unavailable` when
   * it or the vault did not answer.
   */
  startDeviceAuthorization(input: {
    workspaceId: string;
    connectionId: string;
  }): Promise<
    Result<
      { authorizationId: string; verificationUri: string; userCode: string; intervalSeconds: number; expiresAt: Date },
      { code: "provider_not_configured" | "provider_unavailable" }
    >
  >;
  /**
   * #1166: asks the vault once about the device code, which asks the provider no faster than its interval.
   * `connected` names the credential and the account; `denied` and `expired` end it. `authorization_not_found` when the
   * workspace has no such device code; `provider_unavailable` when the provider or the vault did not answer.
   */
  pollDeviceAuthorization(input: {
    workspaceId: string;
    authorizationId: string;
  }): Promise<
    Result<
      | { status: "pending" | "slow_down" | "denied" | "expired" }
      | { status: "connected"; credentialId: string; account: ConnectedAccount },
      { code: "authorization_not_found" | "provider_unavailable" }
    >
  >;
  /**
   * #1166: whether the provider still takes the credential's tokens: `invalid` once a renewal was refused
   * (`invalid_grant`). `credential_not_found` when it is gone; `vault_unavailable` when the vault could not be asked.
   */
  credentialStatus(input: {
    workspaceId: string;
    credentialId: string;
  }): Promise<Result<"active" | "invalid", { code: "credential_not_found" | "vault_unavailable" }>>;
  /**
   * Retires the credential (ADR-0024): its tokens are no longer read. One already gone counts as retired;
   * `vault_unavailable` when the vault could not be asked.
   */
  retire(input: {
    workspaceId: string;
    credentialId: string;
    /** #624: the person whose own account it is; absent for the workspace's, whose retirement retires theirs too. */
    userId?: string;
  }): Promise<Result<void, { code: "vault_unavailable" }>>;
};
