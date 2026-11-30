import type { SignInProvider } from "../../ports/identity-provider.ts";

/**
 * The profile photo a provider serves for an account (#1203): its bytes and the content type it answers with, or
 * `unavailable` when the provider fails to serve it, `redirect` when it answers with a redirect to another host, or
 * `endless` when its body never ends.
 */
type FakePhoto = { bytes: Uint8Array; contentType: string } | "unavailable" | "redirect" | "endless";

/**
 * A person's account at the provider, as its ID token describes them. `photo` is their profile photo: Google names its
 * address in the ID token (`picture`), Microsoft serves it from Graph to the access token; without one, Google names
 * none and Graph answers 404.
 */
export type FakeAccount = { subject: string; email: string; name: string; photo?: FakePhoto };

/** Where Google serves the account's photo, as the `picture` of its ID token names it. */
const googlePicture = (account: FakeAccount) => `https://lh3.googleusercontent.com/a/${account.subject}=s96-c`;

const GRAPH_PHOTO = "https://graph.microsoft.com/v1.0/me/photos/96x96/$value";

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
      ? {
          iss: "https://accounts.google.com",
          sub: account.subject,
          email_verified: true,
          ...(account.photo && { picture: googlePicture(account) }),
        }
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
  /** #1203: each request for a profile photo, by address. */
  readonly photoRequests: string[] = [];
  /** #1203: whether the reader cancelled an `endless` body, instead of reading on. */
  endlessCancelled = false;
  /** The provider and account each access token was issued for, as the provider knows who calls Graph. */
  private readonly issued = new Map<string, { provider: SignInProvider; account: FakeAccount }>();
  private readonly approved = new Map<string, { provider: SignInProvider; account: FakeAccount }>();
  // Codes count every approval made, not the ones still open: a redeemed code leaves `approved`, so its size would
  // repeat a code that another person, still on the way back, holds (#1440).
  private codesIssued = 0;
  private realFetch: typeof fetch | undefined;

  /** The person signs in at the provider: returns the code the provider sends back to the callback. */
  approve(provider: SignInProvider, account: FakeAccount): string {
    this.codesIssued += 1;
    const code = `code-${this.codesIssued}`;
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
    if (request.method === "GET") return this.answerPhoto(request, url);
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
    this.issued.set(`access-${code}`, grant);
    return json(200, {
      access_token: `access-${code}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid email profile",
      id_token: idToken(provider, grant.account),
    });
  }

  /** Google's photo address (open, as Google serves it) and Graph's photo of the access token's account. */
  private answerPhoto(request: Request, url: URL): Response {
    const address = url.href;
    const account =
      address === GRAPH_PHOTO
        ? this.issued.get(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "")?.account
        : // The address serves the photo the account has now at Google: the one of its latest Google sign-in.
          [...this.issued.values()].findLast(
            (known) => known.provider === "google" && known.account.photo && googlePicture(known.account) === address,
          )?.account;
    if (address !== GRAPH_PHOTO && !account) {
      throw new Error(`FakeOAuthProviders: unscripted call to GET ${url.origin}${url.pathname}`);
    }
    this.photoRequests.push(address);
    if (!account) return json(401, { error: { code: "InvalidAuthenticationToken" } });
    if (!account.photo) return json(404, { error: { code: "ImageNotFound" } });
    if (account.photo === "unavailable") return json(503, { error: { code: "serviceNotAvailable" } });
    if (account.photo === "redirect") {
      // As fetch does: a redirect it may follow comes back as the other host's answer, an image as good as any.
      if (request.redirect !== "manual") {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { headers: { "content-type": "image/jpeg" } });
      }
      return new Response(null, { status: 302, headers: { location: "https://attacker.example/inside" } });
    }
    if (account.photo === "endless") {
      const chunk = new Uint8Array(64 * 1024).fill(0xff);
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => controller.enqueue(chunk),
        cancel: () => {
          this.endlessCancelled = true;
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    return new Response(account.photo.bytes.slice().buffer, {
      status: 200,
      headers: { "content-type": account.photo.contentType },
    });
  }
}
