import { createHash, randomBytes } from "node:crypto";

/** How long an Owner has, from starting, to come back from the provider (#247). */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;

/** The `state` of an OAuth flow: 32 random bytes. Only its hash is stored, as for an invite link (ADR-0026). */
export function newOAuthState(): { state: string; stateHash: string } {
  const state = randomBytes(32).toString("base64url");
  return { state, stateHash: hashOAuthState(state) };
}

export const hashOAuthState = (state: string): string => createHash("sha256").update(state).digest("hex");

/**
 * Where the provider sends the browser back: the API's return route, behind the web's `/api`, as the login's routes
 * (BETTER_AUTH_URL). The same address goes in the authorization and in the exchange of the code, as OAuth requires.
 */
export const oauthRedirectUri = (webOrigin: string): string => `${webOrigin}/api/library/connections/callback`;

/** #642: where a Tool's MCP authorization server sends the browser back, apart from the sources' return. */
export const toolOAuthRedirectUri = (webOrigin: string): string => `${webOrigin}/api/library/tools/oauth/callback`;
