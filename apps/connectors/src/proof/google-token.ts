import { z } from "zod";
import { fetchToken, refusal, type Secrets, type TokenAnswer } from "./secrets.ts";

// #260: the renewal of Google's access token, as the vault does it (ADR-0043, `refresh` in
// rust/crates/credentials/src/oauth.rs): a form with the client in it and the refresh token. The proof renews against
// Google's own server, and the answer must be one the vault reads.

/**
 * What the vault reads of the answer besides the access token, when Google gives it. A refresh token that is a string
 * is taken out of `rest` (`fetchToken`); one that is anything else stays, and is an answer the vault does not read.
 */
const VaultReads = z.object({ refresh_token: z.string().optional(), expires_in: z.number().int().optional() });

const TIMEOUT_MS = 10_000;

/**
 * A new access token for the refresh token, from the token endpoint at `url`, registered in `secrets`
 * (`fetchToken`); or the problem, told by the status and a known OAuth code (`refusal`), never by Google's text, and
 * cleaned of the run's secrets.
 */
export async function refreshGoogleToken(options: {
  url: string;
  client: { id: string; secret: string };
  refreshToken: string;
  secrets: Secrets;
}): Promise<{ ok: true; accessToken: string } | { ok: false; problem: string }> {
  let answer: TokenAnswer;
  try {
    answer = await fetchToken(options.secrets, options.url, {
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
  } catch {
    return { ok: false, problem: "Google's token endpoint did not answer" };
  }
  if (answer.status < 200 || answer.status > 299) {
    return { ok: false, problem: options.secrets.clean(`Google refused the refresh token: ${refusal(answer)}`) };
  }
  if (answer.accessToken === undefined || !VaultReads.safeParse(answer.rest).success) {
    return { ok: false, problem: "Google renewed the token in an answer the vault does not read" };
  }
  return { ok: true, accessToken: answer.accessToken };
}
