import type { SignInProvider } from "../../ports/identity-provider.ts";

/** A person's account at the provider, as its ID token describes them. */
export type FakeAccount = { subject: string; email: string; name: string };

const TOKEN_ENDPOINTS: Record<string, SignInProvider> = {
  "https://oauth2.googleapis.com/token": "google",
  "https://login.microsoftonline.com/common/oauth2/v2.0/token": "microsoft",
};

// The Microsoft directory id that every personal account carries in its ID token (claim `tid`).
const MICROSOFT_PERSONAL_DIRECTORY = "9188040d-6c67-4c5b-b112-36a304b66dad";

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An ID token as the provider's token endpoint returns it. The signature is not checked on this path. */
function idToken(provider: SignInProvider, account: FakeAccount): string {
  const now = Math.floor(Date.now() / 1000);
  const claims =
    provider === "google"
      ? { iss: "https://accounts.google.com", sub: account.subject, email_verified: true }
      : {
          iss: `https://login.microsoftonline.com/${MICROSOFT_PERSONAL_DIRECTORY}/v2.0`,
          tid: MICROSOFT_PERSONAL_DIRECTORY,
          oid: account.subject,
          sub: account.subject,
        };
  const payload = {
    ...claims,
    aud: "test-client-id",
    email: account.email,
    name: account.name,
    iat: now,
    exp: now + 3600,
  };
  return `${base64url({ alg: "RS256", kid: "fake" })}.${base64url(payload)}.fake-signature`;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * Google and Microsoft faked at the network edge: while installed, `fetch` to their token endpoints answers
 * from this script, and any other outgoing call fails loudly. The login code runs for real on top of it.
 */
export class FakeOAuthProviders {
  /** Each call to a token endpoint, with the provider and the code it carried. */
  readonly tokenRequests: Array<{ provider: SignInProvider; code: string }> = [];
  private readonly approved = new Map<string, { provider: SignInProvider; account: FakeAccount }>();
  private realFetch: typeof fetch | undefined;

  /** The person signs in at the provider: returns the code the provider sends back to the callback. */
  approve(provider: SignInProvider, account: FakeAccount): string {
    const code = `code-${this.approved.size + 1}`;
    this.approved.set(code, { provider, account });
    return code;
  }

  install(): void {
    this.realFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => this.answer(new Request(input, init));
  }

  restore(): void {
    if (this.realFetch) globalThis.fetch = this.realFetch;
    this.realFetch = undefined;
  }

  private async answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const provider = TOKEN_ENDPOINTS[`${url.origin}${url.pathname}`];
    if (!provider || request.method !== "POST") {
      throw new Error(`FakeOAuthProviders: unscripted call to ${request.method} ${url.origin}${url.pathname}`);
    }
    const code = new URLSearchParams(await request.text()).get("code") ?? "";
    this.tokenRequests.push({ provider, code });
    const grant = this.approved.get(code);
    // A code is good once and only at the provider that issued it, as at the real ones.
    if (!grant || grant.provider !== provider) return json(400, { error: "invalid_grant" });
    this.approved.delete(code);
    return json(200, {
      access_token: `access-${code}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid email profile",
      id_token: idToken(provider, grant.account),
    });
  }
}
