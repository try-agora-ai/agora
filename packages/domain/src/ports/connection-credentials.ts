// The vault of the Connections' credentials (ADR-0043): the only service that knows each provider's client secret.
// It builds the address where an Owner authorizes a source, exchanges the code the provider returns and keeps the
// tokens; the API never sees a token (#247). The implementation calls the vault over HTTP; no type of its contract
// appears here. Ids are bare (ADR-0013).

import type { Result } from "../platform/result.ts";

export type OAuthProvider = "notion" | "google_drive";

/** The account at the provider that authorized: a Notion workspace, a Google account. */
export type ConnectedAccount = { id: string; name: string | null; email: string | null };

export type ConnectionCredentials = {
  /** The provider's authorization address, carrying `state` and coming back to `redirectUri`; rejects without the vault. */
  authorizationUrl(input: { provider: OAuthProvider; state: string; redirectUri: string }): Promise<string>;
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
   * Retires the credential (ADR-0024): its tokens are no longer read. One already gone counts as retired;
   * `vault_unavailable` when the vault could not be asked.
   */
  retire(input: { workspaceId: string; credentialId: string }): Promise<Result<void, { code: "vault_unavailable" }>>;
};
