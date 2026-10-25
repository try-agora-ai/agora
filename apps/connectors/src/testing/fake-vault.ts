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
  /** How many times the access token was asked for. */
  reads = 0;
  #held: { arrived: () => void; released: Promise<void> } | undefined;
  #revokeAfter: { credentialId: string; reads: number } | undefined;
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
    this.#find(credentialId).accessToken = accessToken;
    return this;
  }

  /**
   * The provider stops taking the credential (#255): the vault marked it invalid, and answers `credential_invalid`
   * until an Owner reconnects. The id is the prefixed one, as in `keep`.
   */
  revoke(credentialId: string): this {
    this.#find(credentialId).status = "invalid";
    return this;
  }

  /** An Owner reconnected: the credential holds the tokens of the new authorization, and is active again. */
  replace(credentialId: string, accessToken: string): this {
    const credential = this.#find(credentialId);
    credential.accessToken = accessToken;
    credential.status = "active";
    return this;
  }

  /**
   * The next read stops at the vault: `arrived` settles when it gets there, and it answers after `release`, as the
   * credential was when it arrived. The test changes something meanwhile, as an Owner would.
   */
  holdNextRead(): { arrived: Promise<void>; release: () => void } {
    const arrived = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.#held = { arrived: arrived.resolve, released: released.promise };
    return { arrived: arrived.promise, release: released.resolve };
  }

  /** The credential is revoked once it was read `reads` times, as when the provider stops taking it mid-sync. */
  revokeAfter(credentialId: string, reads: number): this {
    this.#revokeAfter = { credentialId, reads };
    return this;
  }

  #find(credentialId: string): StoredCredential {
    const found = this.#credentials.find((each) => each.credentialId === credentialId);
    if (!found) throw new Error(`FakeVault: no credential ${credentialId}`);
    return found;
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
    this.reads += 1;
    const stored = this.#credentials.find(
      (each) => each.workspaceId === body.data.workspace_id && each.credentialId === body.data.credential_id,
    );
    if (stored && this.#revokeAfter?.credentialId === stored.credentialId) {
      if (this.#revokeAfter.reads > 0) this.#revokeAfter.reads -= 1;
      else {
        stored.status = "invalid";
        this.#revokeAfter = undefined;
      }
    }
    // As the credential is when the read arrives, whatever a held read lets change before it answers.
    const found = stored && { ...stored };
    const held = this.#held;
    this.#held = undefined;
    if (held) {
      held.arrived();
      await held.released;
    }
    // The vault answers the credential of another workspace as one that does not exist.
    if (!found) return problem(response, 404, "credential_not_found", "Not found");
    if (found.status === "invalid") return problem(response, 409, "credential_invalid", "Invalid");
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ access_token: found.accessToken, access_token_expires_at_ms: null, grant: 1 }));
  }
}

function problem(response: ServerResponse, status: number, code: string, title: string): void {
  response
    .writeHead(status, { "content-type": "application/problem+json" })
    .end(JSON.stringify({ type: "about:blank", title, status, code }));
}
