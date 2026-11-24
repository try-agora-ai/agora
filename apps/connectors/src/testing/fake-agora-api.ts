import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { toPublicId } from "@agora/contracts";

/** The token the fake API expects: the API's `CONNECTORS_API_TOKEN`, which the Connectors send back. */
export const AGORA_API_TOKEN = "token-the-api-uses-on-the-connectors-0000";

const INDEXING = /^\/internal\/connectors\/workspaces\/(workspace_[0-9a-f-]+)\/indexing$/;

/**
 * ADR-0159 (#1350): the API at the edge of the network, a real HTTP server that answers the Connectors' one question,
 * whether a workspace may index more, as the contract says. Every workspace may until `stop` says otherwise; a call
 * to any other route is answered 500 and kept in `unscripted`.
 */
export class FakeAgoraApi {
  readonly #stopped = new Set<string>();
  #failing = false;
  /** The workspaces asked about, with their prefix, in order. */
  readonly asked: string[] = [];
  /** Calls to any other route, which the API does not have. */
  readonly unscripted: string[] = [];
  #url = "";
  readonly #server = createServer((request, response) => this.#answer(request, response));

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeAgoraApi: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  /** The workspace reached its plan's limit of chunks: the API answers that it may not index more. */
  stop(workspaceId: string): this {
    this.#stopped.add(toPublicId("workspace", workspaceId));
    return this;
  }

  /** From now on the API answers 500, as one that is failing. */
  fail(): this {
    this.#failing = true;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  #answer(request: IncomingMessage, response: ServerResponse): void {
    const [status, body] = this.#outcome(request);
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  }

  #outcome(request: IncomingMessage): [number, unknown] {
    const workspace = request.method === "GET" ? INDEXING.exec(request.url ?? "")?.[1] : undefined;
    // The Connectors let a document through when the API does not answer, so an unscripted call is kept for the test
    // to see rather than thrown here, where nobody would.
    if (workspace === undefined) {
      this.unscripted.push(`${request.method} ${request.url}`);
      return [500, {}];
    }
    if (request.headers.authorization !== `Bearer ${AGORA_API_TOKEN}`) return [401, {}];
    this.asked.push(workspace);
    if (this.#failing) return [500, {}];
    return [200, { allowed: !this.#stopped.has(workspace) }];
  }
}
