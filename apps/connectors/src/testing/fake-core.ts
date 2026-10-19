import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { CoreContract } from "@agora/contracts";
import type { CoreUpsertRequest } from "../ports/core-client.ts";

const MAX_BODY_BYTES = 64 * 1024 * 1024;

/**
 * The Core at the edge of the network (skill `testes`, "Adaptador"): a real HTTP server that answers its upsert route
 * as the Core's contract says, so the Connectors' own HTTP client is what the tests run. It keeps what it accepted and
 * fails loudly on any route it does not know.
 */
export class FakeCore {
  /** Each document the Core kept, in the order it kept them. */
  readonly kept: CoreUpsertRequest[] = [];
  /** Every call to the upsert route, kept or not. */
  calls = 0;
  readonly #failures: number[] = [];
  readonly #token: string;
  readonly #maxTextBytes: number;
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#answer(request, response);
  });

  constructor(options: { token: string; maxTextBytes?: number }) {
    this.#token = options.token;
    this.#maxTextBytes = options.maxTextBytes ?? 2_000_000;
  }

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeCore: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  /** The next `times` calls answer `status` with the Core's problem, before any of them is kept. */
  failNext(times: number, status = 503): this {
    for (let index = 0; index < times; index++) this.#failures.push(status);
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
    if (request.method !== "POST" || request.url !== "/v1/documents") {
      return problem(response, 500, "internal", `FakeCore: unscripted call ${request.method} ${request.url}`);
    }
    this.calls++;
    if (request.headers.authorization !== `Bearer ${this.#token}`) {
      return problem(response, 401, "unauthorized", "Unauthorized");
    }
    const failure = this.#failures.shift();
    if (failure !== undefined) return problem(response, failure, "internal", "Internal error");
    // The Core's ceiling for a body (`MAX_BODY_BYTES` of rust/crates/core/src/http.rs), which axum answers in plain text.
    if (chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0) > MAX_BODY_BYTES) {
      response.writeHead(413, { "content-type": "text/plain" }).end("length limit exceeded");
      return;
    }
    const parsed = CoreContract.UpsertDocumentRequest.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!parsed.success) return problem(response, 400, "invalid_request", "Invalid request");
    this.kept.push(parsed.data);
    const bytes = parsed.data.sections.reduce(
      (sum, section) => sum + Buffer.byteLength(section.prefix ?? "") + Buffer.byteLength(section.content ?? ""),
      0,
    );
    const body: unknown = {
      document_id: parsed.data.document_id,
      chunk_count: 1,
      embedded_chunks: 1,
      reused_chunks: 0,
      text_bytes: Math.min(bytes, this.#maxTextBytes),
      truncated: bytes > this.#maxTextBytes,
    };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  }
}

function problem(response: ServerResponse, status: number, code: string, title: string): void {
  response
    .writeHead(status, { "content-type": "application/problem+json" })
    .end(JSON.stringify({ type: "about:blank", title, status, code }));
}
