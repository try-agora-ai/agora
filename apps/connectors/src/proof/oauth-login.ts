import { fetchToken, refusal, type Secrets, type TokenAnswer, TokenEndpointError } from "./secrets.ts";

// #260: what `bun run proof:login` does once per token, for the founder to get the proof's tokens without the Ágora
// running (docs/real-sources-proof.md): the address of the provider's consent screen, the exchange of the code it gives
// back, and the line the token goes to in the file outside of git. The address and the exchange are the vault's own
// (ADR-0043, ADR-0044), with the same scopes; the writer's client asks for `drive.file` only.

export type LoginProvider = "google" | "google-writer" | "notion";

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const NOTION_AUTHORIZE = "https://api.notion.com/v1/oauth/authorize";
const SCOPES = {
  google: "https://www.googleapis.com/auth/drive.readonly",
  "google-writer": "https://www.googleapis.com/auth/drive.file",
} as const;

/** The variable each login saves its token to. */
export const SAVED_AS: Record<LoginProvider, string> = {
  google: "PROOF_GOOGLE_REFRESH_TOKEN",
  "google-writer": "PROOF_GOOGLE_WRITER_REFRESH_TOKEN",
  notion: "PROOF_NOTION_ACCESS_TOKEN",
};

/** The address of the provider's consent screen. */
export function authorizationUrl(
  provider: LoginProvider,
  options: { client: { id: string }; redirectUri: string; state: string },
): string {
  const common = { client_id: options.client.id, redirect_uri: options.redirectUri, response_type: "code" };
  if (provider === "notion") {
    return `${NOTION_AUTHORIZE}?${new URLSearchParams({ ...common, owner: "user", state: options.state })}`;
  }
  const params = {
    ...common,
    scope: SCOPES[provider],
    access_type: "offline",
    prompt: "consent",
    state: options.state,
  };
  return `${GOOGLE_AUTHORIZE}?${new URLSearchParams(params)}`;
}

/**
 * The token the code gives, the one the proof keeps: Google's refresh token, or Notion's access token; every token of
 * the answer is registered in `secrets` (`fetchToken`). Notion takes JSON with the client in Basic authentication,
 * Google a form with the client in it, as the vault sends them. A refusal is told by its status and a known OAuth code
 * (`refusal`), never by the provider's text, and cleaned of the run's secrets.
 */
export async function exchangeCode(
  provider: LoginProvider,
  options: {
    client: { id: string; secret: string };
    redirectUri: string;
    code: string;
    /** The provider's token endpoint. */
    tokenUrl: string;
    secrets: Secrets;
  },
): Promise<{ ok: true; token: string } | { ok: false; problem: string }> {
  const grant = { grant_type: "authorization_code", code: options.code, redirect_uri: options.redirectUri };
  const send = () =>
    provider === "notion"
      ? fetchToken(options.secrets, options.tokenUrl, {
          method: "POST",
          headers: {
            authorization: `Basic ${Buffer.from(`${options.client.id}:${options.client.secret}`).toString("base64")}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(grant),
        })
      : fetchToken(options.secrets, options.tokenUrl, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ ...grant, client_id: options.client.id, client_secret: options.client.secret }),
        });
  let answer: TokenAnswer;
  try {
    answer = await send();
  } catch (error) {
    if (error instanceof TokenEndpointError) return { ok: false, problem: error.message };
    throw error;
  }
  if (answer.status < 200 || answer.status > 299) {
    return { ok: false, problem: options.secrets.clean(refusal(answer)) };
  }
  if (answer.accessToken === undefined) return { ok: false, problem: "the answer has no token" };
  if (provider === "notion") return { ok: true, token: answer.accessToken };
  if (answer.refreshToken === undefined) return { ok: false, problem: "Google gave no refresh token" };
  return { ok: true, token: answer.refreshToken };
}

/** The env file's text with `name` set to `value`: its line replaced, or a line added at the end. */
export function withVariable(text: string, name: string, value: string): string {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const line = `${name}=${value}`;
  const at = lines.findIndex((each) => each.startsWith(`${name}=`));
  if (at >= 0) lines[at] = line;
  else lines.push(line);
  return `${lines.join("\n")}\n`;
}
