import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { routeOf, type Shapes, shapeOf } from "./shape.ts";

// The headers of a call that are the connection's, not the call's: the proxy's own fetch sets them again.
const HOP_HEADERS = new Set(["host", "connection", "content-length", "accept-encoding", "transfer-encoding"]);

/**
 * #260: a proxy between the Connectors' adapter and a service (the real one or a fake), for the proof: every call goes
 * on as it came, and every answer comes back as it went, with the headers the adapter reads (`content-type`,
 * `retry-after`); the proxy keeps the shape of each answer by route and status (`shape.ts`), never a value, a token,
 * an id or a header's value.
 */
export class RecordingProxy {
  readonly shapes: Shapes = new Map();
  readonly #target: string;
  readonly #maps: string[];
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#forward(request, response);
  });

  /** `maps` are the fields whose keys are the account's own words (`shapeOf`). */
  constructor(options: { target: string; maps: string[] }) {
    this.#target = options.target.replace(/\/+$/, "");
    this.#maps = options.maps;
  }

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("RecordingProxy: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  async #forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const method = request.method ?? "GET";
      const answer = await fetch(`${this.#target}${request.url ?? ""}`, {
        method,
        headers: Object.fromEntries(
          Object.entries(request.headers).flatMap(([name, value]) =>
            typeof value === "string" && !HOP_HEADERS.has(name) ? [[name, value]] : [],
          ),
        ),
        ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
      });
      const body = Buffer.from(await answer.arrayBuffer());
      const headers: Record<string, string> = {};
      for (const name of ["content-type", "retry-after"]) {
        const value = answer.headers.get(name);
        if (value !== null) headers[name] = value;
      }
      this.#record(`${routeOf(method, request.url ?? "/")} ${answer.status}`, headers["content-type"] ?? "", body);
      response.writeHead(answer.status, headers).end(body);
    } catch {
      // The call or the answer broke on the way (no answer, or one cut after its headers): the adapter sees the network
      // fail, as it would without the proxy, and nothing is recorded. Nothing is left to reject outside of this handler,
      // so the run goes on to its tear-down.
      response.destroy();
    }
  }

  /**
   * Keeps the shape of one answer under its route and status: a JSON's paths and types, or that it is not JSON. The
   * `content-type` only tells which: its value is the service's text, and the shapes go to the report.
   */
  #record(route: string, contentType: string, body: Buffer): void {
    const type = contentType.split(";")[0]?.trim() ?? "";
    let shape: string[];
    if (type === "application/json") {
      try {
        shape = shapeOf(JSON.parse(body.toString("utf8")), { maps: this.#maps });
      } catch {
        shape = ["$: invalid json"];
      }
    } else {
      shape = ["$: not json"];
    }
    const kept = this.shapes.get(route) ?? new Set<string>();
    for (const entry of shape) kept.add(entry);
    this.shapes.set(route, kept);
  }
}
