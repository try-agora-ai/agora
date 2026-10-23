import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

// #261: Notion's and Google's OAuth faked at the network edge for the end-to-end run, in the formats the vault reads
// (rust/crates/credentials/src/oauth.rs): the authorization approves at once and sends the browser back with a code;
// the token endpoints take each code once and hand out the access token the fake Notion and Drive accept; and
// Google's account is read from the Drive API's `about`. No real provider is ever called.

/** The OAuth client the vault is configured with, for both providers. */
export const FAKE_OAUTH_CLIENT = { id: "e2e-client", secret: "e2e-client-secret-not-for-any-real-provider" };

/** The access token of each source: the fake Notion and Drive accept only these. */
export const SOURCE_TOKENS = { notion: "e2e-notion-access-token", google: "e2e-drive-access-token" } as const;

/** The account that authorizes at each provider: Notion's workspace, and the Google account. */
export const SOURCE_ACCOUNTS = {
  notion: { workspaceId: "acme-notion-workspace", workspaceName: "Acme", email: "agora-admin@acme.test" },
  google: { permissionId: "acme-agora-admin", displayName: "Agora admin", email: "agora-admin@acme.test" },
} as const;

type Provider = keyof typeof SOURCE_TOKENS;

export class FakeOAuth {
  /** The codes handed out and not yet exchanged, with their provider. */
  readonly #codes = new Map<string, Provider>();
  #url = "";
  readonly #server = createServer((request, response) => {
    // A client that drops the connection mid-body rejects the read: only that request ends.
    this.#answer(request, response).catch(() => response.destroy());
  });

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeOAuth: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  /** The vault's `CREDENTIALS_*` variables of both providers, pointing here. */
  vaultEnv(): Record<string, string> {
    return {
      CREDENTIALS_NOTION_CLIENT_ID: FAKE_OAUTH_CLIENT.id,
      CREDENTIALS_NOTION_CLIENT_SECRET: FAKE_OAUTH_CLIENT.secret,
      CREDENTIALS_NOTION_AUTHORIZE_URL: `${this.#url}/notion/authorize`,
      CREDENTIALS_NOTION_TOKEN_URL: `${this.#url}/notion/token`,
      CREDENTIALS_GOOGLE_CLIENT_ID: FAKE_OAUTH_CLIENT.id,
      CREDENTIALS_GOOGLE_CLIENT_SECRET: FAKE_OAUTH_CLIENT.secret,
      CREDENTIALS_GOOGLE_AUTHORIZE_URL: `${this.#url}/google/authorize`,
      CREDENTIALS_GOOGLE_TOKEN_URL: `${this.#url}/google/token`,
      CREDENTIALS_GOOGLE_ACCOUNT_URL: `${this.#url}/google/about`,
    };
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url ?? "/", "http://oauth");
    const route = `${request.method} ${url.pathname}`;

    const authorize = /^GET \/(notion|google)\/authorize$/.exec(route);
    if (authorize) return this.#authorize(response, authorize[1] === "notion" ? "notion" : "google", url.searchParams);
    if (route === "POST /notion/token") {
      const expected = `Basic ${Buffer.from(`${FAKE_OAUTH_CLIENT.id}:${FAKE_OAUTH_CLIENT.secret}`).toString("base64")}`;
      if (request.headers.authorization !== expected) return send(response, 401, { error: "invalid_client" });
      const grant: unknown = JSON.parse(body);
      const code = typeof grant === "object" && grant !== null && "code" in grant ? grant.code : undefined;
      if (typeof code !== "string" || !this.#take(code, "notion"))
        return send(response, 400, { error: "invalid_grant" });
      const account = SOURCE_ACCOUNTS.notion;
      return send(response, 200, {
        ...tokens(SOURCE_TOKENS.notion),
        bot_id: "e2e-bot",
        workspace_id: account.workspaceId,
        workspace_name: account.workspaceName,
        owner: { type: "user", user: { person: { email: account.email } } },
      });
    }
    if (route === "POST /google/token") {
      const form = new URLSearchParams(body);
      if (form.get("client_id") !== FAKE_OAUTH_CLIENT.id || form.get("client_secret") !== FAKE_OAUTH_CLIENT.secret) {
        return send(response, 401, { error: "invalid_client" });
      }
      if (!this.#take(form.get("code") ?? "", "google")) return send(response, 400, { error: "invalid_grant" });
      return send(response, 200, {
        ...tokens(SOURCE_TOKENS.google),
        scope: "https://www.googleapis.com/auth/drive.readonly",
      });
    }
    if (route === "GET /google/about") {
      if (request.headers.authorization !== `Bearer ${SOURCE_TOKENS.google}`) {
        return send(response, 401, { error: { code: 401, message: "Invalid Credentials" } });
      }
      const { permissionId, displayName, email } = SOURCE_ACCOUNTS.google;
      return send(response, 200, { user: { permissionId, displayName, emailAddress: email } });
    }
    send(response, 404, { error: `FakeOAuth: unscripted call ${route}` });
  }

  /** The person approves at the provider's screen: back to `redirect_uri` with a code and the same `state`. */
  #authorize(response: ServerResponse, provider: Provider, query: URLSearchParams): void {
    const redirect = query.get("redirect_uri");
    const state = query.get("state");
    if (redirect === null || state === null) {
      send(response, 400, { error: "invalid_request" });
      return;
    }
    if (query.get("client_id") !== FAKE_OAUTH_CLIENT.id) {
      send(response, 400, { error: "invalid_client" });
      return;
    }
    const code = `e2e-${provider}-code-${randomUUID()}`;
    this.#codes.set(code, provider);
    const back = new URL(redirect);
    back.searchParams.set("code", code);
    back.searchParams.set("state", state);
    response.writeHead(302, { location: back.toString() }).end();
  }

  /** A code is taken once, by the provider that handed it out. */
  #take(code: string, provider: Provider): boolean {
    if (this.#codes.get(code) !== provider) return false;
    this.#codes.delete(code);
    return true;
  }
}

/** A token answer: the access token lasts an hour, so the vault never renews it during a run. */
const tokens = (accessToken: string) => ({
  access_token: accessToken,
  token_type: "bearer",
  refresh_token: `${accessToken}-refresh`,
  expires_in: 3600,
});

function send(response: ServerResponse, status: number, body: Record<string, unknown>): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}
