import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { CredentialsContract } from "@agora/contracts";

/** The token the fake vault expects, as the Connectors' in its `CREDENTIALS_CALLER_TOKENS`. */
export const VAULT_TOKEN = "token-of-the-connectors-at-the-vault-000";

type StoredCredential = {
  workspaceId: string;
  credentialId: string;
  accessToken: string;
  status: "active" | "invalid";
};

/**
 * The vault at the edge of the network (ADR-0043): a real HTTP server that answers the read of an access token as the
 * vault's contract says, for the credentials a test keeps in it. Every other route fails loudly.
 */
export class FakeVault {
  readonly #credentials: StoredCredential[] = [];
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#answer(request, response);
  });

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeVault: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  /** Keeps a credential, with prefixed ids as the vault takes them. */
  keep(credential: StoredCredential): this {
    this.#credentials.push(credential);
    return this;
  }

  /**
   * The vault renewed the credential's access token at the provider (#247: it does on a read, close to the token's
   * end), and hands out `accessToken` from now on.
   */
  renew(credentialId: string, accessToken: string): this {
    const found = this.#credentials.find((each) => each.credentialId === credentialId);
    if (!found) throw new Error(`FakeVault: no credential ${credentialId}`);
    found.accessToken = accessToken;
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
    if (request.method !== "POST" || request.url !== "/v1/credentials/access-token") {
      return problem(response, 500, "internal", `FakeVault: unscripted call ${request.method} ${request.url}`);
    }
    if (request.headers.authorization !== `Bearer ${VAULT_TOKEN}`) {
      return problem(response, 401, "unauthorized", "Unauthorized");
    }
    const body = CredentialsContract.CredentialRequest.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!body.success) return problem(response, 400, "invalid_request", "Invalid request");
    const found = this.#credentials.find(
      (each) => each.workspaceId === body.data.workspace_id && each.credentialId === body.data.credential_id,
    );
    // The vault answers the credential of another workspace as one that does not exist.
    if (!found) return problem(response, 404, "credential_not_found", "Not found");
    if (found.status === "invalid") return problem(response, 409, "credential_invalid", "Invalid");
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ access_token: found.accessToken, access_token_expires_at_ms: null }));
  }
}

function problem(response: ServerResponse, status: number, code: string, title: string): void {
  response
    .writeHead(status, { "content-type": "application/problem+json" })
    .end(JSON.stringify({ type: "about:blank", title, status, code }));
}
