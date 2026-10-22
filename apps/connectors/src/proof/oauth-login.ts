import { z } from "zod";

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

const TokenAnswer = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional() });

/**
 * The token the code gives, the one the proof keeps: Google's refresh token, or Notion's access token. Notion takes
 * JSON with the client in Basic authentication, Google a form with the client in it, as the vault sends them. A
 * refusal is told by status and OAuth code, never by the code or a token.
 */
export async function exchangeCode(
  provider: LoginProvider,
  options: { client: { id: string; secret: string }; redirectUri: string; code: string },
): Promise<{ ok: true; token: string } | { ok: false; problem: string }> {
  const grant = { grant_type: "authorization_code", code: options.code, redirect_uri: options.redirectUri };
  const response =
    provider === "notion"
      ? await fetch("https://api.notion.com/v1/oauth/token", {
          method: "POST",
          headers: {
            authorization: `Basic ${Buffer.from(`${options.client.id}:${options.client.secret}`).toString("base64")}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(grant),
        })
      : await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ ...grant, client_id: options.client.id, client_secret: options.client.secret }),
        });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(body);
    return { ok: false, problem: `${response.status} ${error.success ? error.data.error : "no OAuth error"}` };
  }
  const answer = TokenAnswer.safeParse(body);
  if (!answer.success) return { ok: false, problem: "the answer has no token" };
  if (provider === "notion") return { ok: true, token: answer.data.access_token };
  if (answer.data.refresh_token === undefined) return { ok: false, problem: "Google gave no refresh token" };
  return { ok: true, token: answer.data.refresh_token };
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
