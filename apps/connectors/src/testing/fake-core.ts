import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { CoreContract } from "@agora/contracts";
import type { z } from "zod";
import type { CoreUpsertRequest } from "../ports/core-client.ts";

type ExtractResponse = z.infer<typeof CoreContract.ExtractResponse>;
/** What the extraction answers: the file's sections, or the Core's problem with its status and code. */
type ExtractAnswer = ExtractResponse | { status: number; code: string };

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
  /** Each document removed (#252), in order: a later upsert of it brings it back, as in the Core. */
  readonly removed: string[] = [];
  readonly #gone = new Set<string>();
  /** #316: each data source removed, in order: its documents leave the search, and a later write to it is refused. */
  readonly removedDataSources: string[] = [];
  /** #288: the last version applied to each document, by data source and id, as the Core keeps it. */
  readonly #versions = new Map<string, number>();
  /** Each file sent to the extraction (#249): its type and its bytes. */
  readonly extracted: { kind: string; bytes: Buffer }[] = [];
  readonly #extractions: ExtractAnswer[] = [];
  readonly #failures: number[] = [];
  /** #317: every upsert answers 503, as the Core down does, until the test brings it back. */
  #upsertsDown = false;
  readonly #token: string;
  readonly #maxTextBytes: number;
  readonly #readsFiles: boolean;
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#answer(request, response);
  });

  /**
   * With `readsFiles`, an extraction nobody scripted reads the file instead of failing (#253): a CSV is linearized as
   * the Core does it, "Column: value" under its header, and any other file is read as UTF-8 text.
   */
  constructor(options: { token: string; maxTextBytes?: number; readsFiles?: boolean }) {
    this.#token = options.token;
    this.#maxTextBytes = options.maxTextBytes ?? 2_000_000;
    this.#readsFiles = options.readsFiles ?? false;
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

  /**
   * The documents the Core keeps whose title or text has `words`, in any capitals: the last version of each, as a
   * search would find them (#251). Its parents tell where it sits in the tree.
   */
  search(words: string): { document_id: string; kind: string; parents: string[] }[] {
    const latest = new Map(this.kept.map((document) => [document.document_id, document]));
    const wanted = words.toLowerCase();
    return [...latest.values()]
      .filter((document) => !this.#gone.has(document.document_id))
      .filter((document) => !this.removedDataSources.includes(document.data_source_id))
      .filter((document) =>
        [document.title, ...document.sections.flatMap((section) => [section.prefix ?? "", section.content ?? ""])]
          .join("\n")
          .toLowerCase()
          .includes(wanted),
      )
      .map(({ document_id, kind, parents }) => ({ document_id, kind, parents }));
  }

  /** The next call to the extraction answers `answer`; a call without one fails loudly. */
  willExtract(answer: ExtractAnswer): this {
    this.#extractions.push(answer);
    return this;
  }

  /** The next `times` calls answer `status` with the Core's problem, before any of them is kept. */
  failNext(times: number, status = 503): this {
    for (let index = 0; index < times; index++) this.#failures.push(status);
    return this;
  }

  /**
   * #317: from now on every upsert answers 503, as the Core down does, until `upsertsBack`. Only the upserts: a sync
   * that reads a file through the extraction, or takes a document out, still reaches the Core.
   */
  upsertsDown(): this {
    this.#upsertsDown = true;
    return this;
  }

  /** #317: the upserts reach the Core again. */
  upsertsBack(): this {
    this.#upsertsDown = false;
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
    if (request.method === "POST" && request.url?.startsWith("/v1/extract?")) {
      return this.#extract(request, Buffer.concat(chunks), response);
    }
    if (request.method === "POST" && request.url === "/v1/data-sources/remove") {
      return this.#removeDataSource(request, Buffer.concat(chunks), response);
    }
    if (request.method === "POST" && request.url === "/v1/documents/remove") {
      return this.#remove(request, Buffer.concat(chunks), response);
    }
    if (request.method !== "POST" || request.url !== "/v1/documents") {
      return problem(response, 500, "internal", `FakeCore: unscripted call ${request.method} ${request.url}`);
    }
    this.calls++;
    if (request.headers.authorization !== `Bearer ${this.#token}`) {
      return problem(response, 401, "unauthorized", "Unauthorized");
    }
    if (this.#upsertsDown) return problem(response, 503, "internal", "Internal error");
    const failure = this.#failures.shift();
    if (failure !== undefined) return problem(response, failure, "internal", "Internal error");
    // The Core's ceiling for a body (`MAX_BODY_BYTES` of rust/crates/core/src/http.rs), which axum answers in plain text.
    if (chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0) > MAX_BODY_BYTES) {
      response.writeHead(413, { "content-type": "text/plain" }).end("length limit exceeded");
      return;
    }
    const parsed = CoreContract.UpsertDocumentRequest.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!parsed.success) return problem(response, 400, "invalid_request", "Invalid request");
    if (parsed.data.version == null) return unversioned(response);
    if (this.removedDataSources.includes(parsed.data.data_source_id)) {
      return problem(response, 404, "data_source_not_found", "Data source not found");
    }
    if (this.#superseded(parsed.data, parsed.data.version)) {
      const body = { document_id: parsed.data.document_id, chunk_count: 0, embedded_chunks: 0, reused_chunks: 0 };
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ...body, text_bytes: 0, truncated: false, superseded: true }));
      return;
    }
    this.kept.push(parsed.data);
    this.#gone.delete(parsed.data.document_id);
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

  /** The Core's removal (ADR-0042): the document leaves the search; `removed` is false when it was not there. */
  async #remove(request: IncomingMessage, body: Buffer, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${this.#token}`) {
      return problem(response, 401, "unauthorized", "Unauthorized");
    }
    const failure = this.#failures.shift();
    if (failure !== undefined) return problem(response, failure, "internal", "Internal error");
    const parsed = CoreContract.RemoveDocumentRequest.safeParse(JSON.parse(body.toString("utf8")));
    if (!parsed.success) return problem(response, 400, "invalid_request", "Invalid request");
    if (parsed.data.version == null) return unversioned(response);
    if (this.#superseded(parsed.data, parsed.data.version)) {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ removed: false, superseded: true }));
      return;
    }
    const id = parsed.data.document_id;
    const present = this.kept.some((document) => document.document_id === id) && !this.#gone.has(id);
    this.#gone.add(id);
    if (present) this.removed.push(id);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ removed: present }));
  }

  /** #316: the data source leaves the Core with its documents; `removed` is false the second time. */
  async #removeDataSource(request: IncomingMessage, body: Buffer, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${this.#token}`) {
      return problem(response, 401, "unauthorized", "Unauthorized");
    }
    const failure = this.#failures.shift();
    if (failure !== undefined) return problem(response, failure, "internal", "Internal error");
    const parsed = CoreContract.RemoveDataSourceRequest.safeParse(JSON.parse(body.toString("utf8")));
    if (!parsed.success) return problem(response, 400, "invalid_request", "Invalid request");
    const removed = !this.removedDataSources.includes(parsed.data.data_source_id);
    if (removed) this.removedDataSources.push(parsed.data.data_source_id);
    const documents = removed
      ? new Set(
          this.kept
            .filter((document) => document.data_source_id === parsed.data.data_source_id)
            .map((document) => document.document_id),
        ).size
      : 0;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ removed, documents }));
  }

  /**
   * #288: a write with a version below the last one applied to its document changes nothing, as in the Core; otherwise
   * its version becomes the document's.
   */
  #superseded(write: { data_source_id: string; document_id: string }, version: number): boolean {
    const key = `${write.data_source_id}/${write.document_id}`;
    const last = this.#versions.get(key);
    if (last !== undefined && version < last) return true;
    this.#versions.set(key, version);
    return false;
  }

  async #extract(request: IncomingMessage, body: Buffer, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${this.#token}`) {
      return problem(response, 401, "unauthorized", "Unauthorized");
    }
    const kind = new URL(request.url ?? "", "http://core").searchParams.get("kind") ?? "";
    this.extracted.push({ kind, bytes: body });
    const answer = this.#extractions.shift() ?? (this.#readsFiles ? readFile(kind, body) : undefined);
    if (answer === undefined) return problem(response, 500, "internal", "FakeCore: unscripted extraction");
    if ("code" in answer) return problem(response, answer.status, answer.code, "Refused");
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
  }
}

/** The file read as the Core reads it, for a test that needs no exact extraction: see the constructor. */
function readFile(kind: string, bytes: Buffer): ExtractResponse {
  const text = bytes.toString("utf8");
  if (kind !== "csv")
    return { sections: [{ level: 0, content: text }], text_bytes: bytes.byteLength, truncated: false };
  const [header = [], ...rows] = csvRows(text);
  const sections = [
    { level: 1, prefix: header.join(" | ") },
    ...rows.map((row) => ({
      level: 2,
      content: row.flatMap((value, index) => (value === "" ? [] : [`${header[index]}: ${value}`])).join("\n"),
    })),
  ];
  return { sections, rows: rows.length, text_bytes: bytes.byteLength, truncated: false };
}

/** The rows of a comma separated text, with quoted fields (`"a, b"`, `"say ""hi"""`). */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      rows.push([...row, field]);
      row = [];
      field = "";
    } else if (char !== "\r") field += char;
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows;
}

/**
 * #288: the Core still applies a write without a version, for a caller that sends none; the fake refuses it, so every
 * test that takes a document to it or out of it proves the Connectors send one.
 */
function unversioned(response: ServerResponse): void {
  problem(response, 400, "invalid_request", "FakeCore: a write without a version");
}

function problem(response: ServerResponse, status: number, code: string, title: string): void {
  response
    .writeHead(status, { "content-type": "application/problem+json" })
    .end(JSON.stringify({ type: "about:blank", title, status, code }));
}
