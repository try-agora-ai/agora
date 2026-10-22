import { z } from "zod";

// #260: the renewal of Google's access token, as the vault does it (ADR-0043, `refresh` in
// rust/crates/credentials/src/oauth.rs): a form with the client in it and the refresh token. The proof renews against
// Google's own server, and the answer must be one the vault reads.

/** What the vault reads of the answer (`TokenAnswer`): the access token, and the rest when Google gives it. */
const VaultReads = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().int().optional(),
});

const OAuthError = z.object({ error: z.string() });

const TIMEOUT_MS = 10_000;

/**
 * A new access token for the refresh token, from the token endpoint at `url`; or the problem, told by the status and
 * Google's OAuth code, never by a token or the client's secret.
 */
export async function refreshGoogleToken(options: {
  url: string;
  client: { id: string; secret: string };
  refreshToken: string;
}): Promise<{ ok: true; accessToken: string } | { ok: false; problem: string }> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: options.refreshToken,
        client_id: options.client.id,
        client_secret: options.client.secret,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await response.json().catch(() => undefined);
  } catch {
    return { ok: false, problem: "Google's token endpoint did not answer" };
  }
  if (!response.ok) {
    const error = OAuthError.safeParse(body);
    const code = error.success ? error.data.error : "no OAuth error";
    return { ok: false, problem: `Google refused the refresh token: ${response.status} ${code}` };
  }
  const answer = VaultReads.safeParse(body);
  if (!answer.success) return { ok: false, problem: "Google renewed the token in an answer the vault does not read" };
  return { ok: true, accessToken: answer.data.access_token };
}
