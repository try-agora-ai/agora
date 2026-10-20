import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

/**
 * A proxy in front of a fake service that holds the requests to one path until the test releases them, as a slow
 * network or a busy server would: the caller may give up on such a request, and the service still gets it later.
 * Every other request goes through at once.
 */
export class HoldingProxy {
  readonly #target: string;
  readonly #path: string;
  readonly #held: (() => Promise<void>)[] = [];
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#handle(request, response);
  });

  constructor(options: { target: string; path: string }) {
    this.#target = options.target;
    this.#path = options.path;
  }

  get url(): string {
    return this.#url;
  }

  /** How many requests wait to be released. */
  get holding(): number {
    return this.#held.length;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("HoldingProxy: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  /** Sends every request held so far on to the service; resolves once the service answered each of them. */
  async release(): Promise<void> {
    for (const send of this.#held.splice(0)) await send();
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const send = async () => {
      const answer = await fetch(`${this.#target}${request.url ?? ""}`, {
        method: request.method ?? "GET",
        headers: Object.fromEntries(
          Object.entries(request.headers).flatMap(([name, value]) =>
            typeof value === "string" && name !== "host" && name !== "connection" ? [[name, value]] : [],
          ),
        ),
        ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
      });
      const body = Buffer.from(await answer.arrayBuffer());
      // The caller may have given up: its socket is gone, and the answer is dropped.
      if (!response.destroyed) {
        response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "" }).end(body);
      }
    };
    if (request.url === this.#path) this.#held.push(send);
    else await send();
  }
}
