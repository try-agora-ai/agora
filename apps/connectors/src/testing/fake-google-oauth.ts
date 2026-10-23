import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";

// #260: Google's OAuth server at the edge of the network, for the proof against the real services: its token endpoint
// renews an access token from a refresh token, as the vault asks it (ADR-0043). Its answers, in `oauth/google-token.json`,
// are the ones the vault's own fake gives (`google_token` in rust/crates/credentials/tests/common/fake_provider.rs);
// the proof compares them with Google's. Any other call fails loudly.

const Answers = z.object({
  refresh: z.looseObject({ access_token: z.string(), refresh_token: z.string() }),
  invalid_grant: z.looseObject({ error: z.literal("invalid_grant") }),
  invalid_client: z.looseObject({ error: z.literal("invalid_client") }),
});

const ANSWERS = Answers.parse(JSON.parse(readFileSync(new URL("./oauth/google-token.json", import.meta.url), "utf8")));

export class FakeGoogleOAuth {
  /** How many times the token endpoint was called. */
  calls = 0;
  readonly #client: { id: string; secret: string };
  readonly #refreshToken: string;
  readonly #accessToken: string;
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#answer(request, response);
  });

  /** Takes `refreshToken` of the client, and renews it into `accessToken`. */
  constructor(options: { client: { id: string; secret: string }; refreshToken: string; accessToken: string }) {
    this.#client = options.client;
    this.#refreshToken = options.refreshToken;
    this.#accessToken = options.accessToken;
  }

  /** The token endpoint's address. */
  get url(): string {
    return `${this.#url}/token`;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") {
      throw new Error("FakeGoogleOAuth: not listening on a TCP port");
    }
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    if (request.method !== "POST" || request.url !== "/token") {
      return send(response, 500, { error: `FakeGoogleOAuth: ${request.method} ${request.url}` });
    }
    // Google takes the client in the form, as the vault sends it.
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    this.calls += 1;
    if (form.get("client_id") !== this.#client.id || form.get("client_secret") !== this.#client.secret) {
      return send(response, 401, ANSWERS.invalid_client);
    }
    if (form.get("grant_type") !== "refresh_token" || form.get("refresh_token") !== this.#refreshToken) {
      return send(response, 400, ANSWERS.invalid_grant);
    }
    send(response, 200, { ...ANSWERS.refresh, access_token: this.#accessToken, refresh_token: this.#refreshToken });
  }
}

function send(response: ServerResponse, status: number, body: Record<string, unknown>): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}
