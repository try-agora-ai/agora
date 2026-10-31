// #384: the token of a Tool's credential, read from the vault of the Connections' credentials (ADR-0043, ADR-0063) by
// the Run Worker, the only service it lets read a token of provider `mcp`. The token is held for the one call it is
// read for and is never part of an error, a log or a span.

import type { Result } from "../platform/result.ts";

/**
 * Why no token was read: `credential_invalid`, the vault marked the credential invalid; `credential_not_found`, it
 * is gone (retired with its Tool); `vault_unavailable`, the vault did not answer or is not configured.
 */
type ToolTokenError = { code: "credential_invalid" | "credential_not_found" | "vault_unavailable" };

/** A token and the grant it came from: a refusal of the token marks that grant, whichever the Room was read with. */
type ToolToken = { token: string; grant: number };

export type ToolTokens = {
  /** The token the credential `credentialId` of the workspace holds now. */
  readToolToken(input: {
    workspaceId: string;
    credentialId: string;
    /** #625: the person whose own account the credential is, on a personal Tool; the vault finds no other's. */
    userId?: string;
  }): Promise<Result<ToolToken, ToolTokenError>>;
};
