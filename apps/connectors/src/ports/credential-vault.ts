/**
 * The vault of the Connections' credentials (ADR-0043), as the Connectors use it: only to read the access token of a
 * Connection, already renewed by the vault. The token is a secret: it never goes to a log, a span, Temporal's history
 * nor a table of the Connectors (#251). Ids are bare (ADR-0013).
 */
export interface CredentialVault {
  /**
   * The access token of the credential. `credential_not_found` for one the workspace does not have, or retired;
   * `credential_invalid` once the provider stopped taking it; `vault_unavailable` when the vault, or the provider it
   * renews the token with, did not answer.
   */
  accessToken(
    workspaceId: string,
    credentialId: string,
  ): Promise<
    | { ok: true; value: string }
    | { ok: false; error: { code: "credential_not_found" | "credential_invalid" | "vault_unavailable" } }
  >;
}
