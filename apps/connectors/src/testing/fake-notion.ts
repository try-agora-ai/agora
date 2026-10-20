import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";

// #251: Notion's public API at the edge of the network, for the Connectors' tests: a real HTTP server that answers
// from responses in the API's format, at the version the Connectors fix (2026-03-11). The workspace of `acme-workspace.json`
// is the starting point; a test adds pages, makes the next calls answer 429, or changes the token. Any route it does not
// know fails loudly.

type Json = Record<string, unknown>;

/** An object of the recorded workspace: what the fake looks at in it, and the rest as Notion gave it. */
const RecordedObject = z.looseObject({ id: z.string(), parent: z.looseObject({}).optional() });
type RecordedObject = z.infer<typeof RecordedObject>;

const RecordedWorkspace = z.object({
  pages: z.array(RecordedObject),
  databases: z.array(RecordedObject),
  data_sources: z.array(RecordedObject),
  blocks: z.record(z.string(), z.array(RecordedObject)),
});

const RecordedErrors = z.record(z.string(), z.looseObject({ status: z.number() }));

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./notion/${name}`, import.meta.url), "utf8"));

const ERRORS = RecordedErrors.parse(fixture("errors.json"));
const RequestBody = z.looseObject({
  start_cursor: z.string().optional(),
  filter: z
    .union([
      z.object({ property: z.string(), value: z.string() }),
      z.object({ timestamp: z.literal("created_time"), created_time: z.object({ on_or_after: z.string() }) }),
    ])
    .optional(),
  sorts: z.array(z.object({ timestamp: z.literal("created_time"), direction: z.literal("ascending") })).optional(),
});

/** The ids of the objects of `acme-workspace.json`, by what they are. */
export const ACME = {
  handbook: "1a2b3c4d-0001-4000-8000-000000000001",
  holidays: "1a2b3c4d-0002-4000-8000-000000000002",
  regional: "1a2b3c4d-0003-4000-8000-000000000003",
  minutes: "1a2b3c4d-0004-4000-8000-000000000004",
  beta: "1a2b3c4d-0011-4000-8000-000000000011",
  designer: "1a2b3c4d-0012-4000-8000-000000000012",
  globex: "1a2b3c4d-0013-4000-8000-000000000013",
  tasks: "1a2b3c4d-00d1-4000-8000-0000000000d1",
  crm: "1a2b3c4d-00d2-4000-8000-0000000000d2",
} as const;

export const NOTION_VERSION = "2026-03-11";

/** The id of a block of a page written by `addPage`. */
let blockCount = 0;

export class FakeNotion {
  /** Every call, as `METHOD /path`, in order: the 429s and refusals included. */
  readonly calls: string[] = [];
  readonly #pages: RecordedObject[];
  readonly #databases: RecordedObject[];
  readonly #dataSources: RecordedObject[];
  readonly #blocks: Record<string, RecordedObject[]>;
  #token: string;
  #pageSize: number;
  #rateLimited: { times: number; retryAfter: string } | undefined;
  #queryCap: number | undefined;
  #url = "";
  readonly #server = createServer((request, response) => {
    void this.#answer(request, response);
  });

  /** `pageSize` is the most a list gives at a time (Notion's is 100), so a test sees the cursors at work. */
  constructor(options: { token: string; pageSize?: number }) {
    const workspace = RecordedWorkspace.parse(fixture("acme-workspace.json"));
    this.#pages = workspace.pages;
    this.#databases = workspace.databases;
    this.#dataSources = workspace.data_sources;
    this.#blocks = workspace.blocks;
    this.#token = options.token;
    this.#pageSize = options.pageSize ?? 100;
  }

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeNotion: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  /** From now on, a list gives at most `pageSize` at a time: a test of many objects needs no thousands of calls. */
  setPageSize(pageSize: number): this {
    this.#pageSize = pageSize;
    return this;
  }

  /**
   * From now on, Notion takes `token` and no other (#255): the token of the authorization an Owner reconnected the
   * Connection with, for the same workspace.
   */
  acceptToken(token: string): this {
    this.#token = token;
    return this;
  }

  /** From now on, Notion refuses the Connection's token, as it does once the Owner removes the integration. */
  refuseToken(): this {
    this.#token = "a token the Connection does not have";
    return this;
  }

  /** The next `times` calls answer 429, with `Retry-After` in seconds, as Notion's limit of requests does. */
  rateLimitNext(times: number, retryAfterSeconds = 1): this {
    this.#rateLimited = { times, retryAfter: String(retryAfterSeconds) };
    return this;
  }

  /**
   * From now on, a query of a table gives at most `results` of the rows it matches, as Notion's limit of 10,000 results
   * per query does: past it, `has_more` is false and every page of the answer says `request_status: incomplete`.
   */
  capQueriesAt(results: number): this {
    this.#queryCap = results;
    return this;
  }

  /** A row of a table of a database, without blocks, created at `createdTime`. */
  addRow(row: { id: string; dataSourceId: string; title: string; createdTime: string }): this {
    const table = this.#dataSources.find((each) => each.id === row.dataSourceId);
    const recorded = this.#pages.find((each) => each.parent?.data_source_id === row.dataSourceId);
    if (!table || !recorded) throw new Error(`FakeNotion: no recorded table ${row.dataSourceId} with a row`);
    this.#pages.push({
      ...recorded,
      id: row.id,
      created_time: row.createdTime,
      properties: { Name: { id: "title", type: "title", title: [richText(row.title)] } },
      url: `https://app.notion.com/p/${row.id.replace(/-/g, "")}`,
    });
    this.#blocks[row.id] = [];
    return this;
  }

  /**
   * A page at the top of the workspace, with one paragraph per text: what a test needs beyond the recorded workspace
   * (a page past the ceiling of text).
   */
  addPage(page: { id: string; title: string; paragraphs: string[] }): this {
    const recorded = this.#pages.find((each) => each.id === ACME.minutes);
    this.#pages.push({
      ...recorded,
      id: page.id,
      properties: { title: { id: "title", type: "title", title: [richText(page.title)] } },
      url: `https://app.notion.com/p/${page.id.replace(/-/g, "")}`,
    });
    this.#blocks[page.id] = page.paragraphs.map((text) => {
      blockCount += 1;
      return {
        object: "block",
        id: `b10cadd0-0000-4000-8000-${String(blockCount).padStart(12, "0")}`,
        parent: { type: "page_id", page_id: page.id },
        has_children: false,
        in_trash: false,
        type: "paragraph",
        paragraph: { rich_text: [richText(text)], color: "default" },
      };
    });
    return this;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const url = new URL(request.url ?? "/", "http://notion");
    const route = `${request.method} ${url.pathname}`;
    this.calls.push(route);
    if (request.headers.authorization !== `Bearer ${this.#token}`) return error(response, "unauthorized");
    if (request.headers["notion-version"] !== NOTION_VERSION) {
      return send(response, 400, { object: "error", status: 400, code: "missing_version", message: "Bad version." });
    }
    if (this.#rateLimited && this.#rateLimited.times > 0) {
      this.#rateLimited.times -= 1;
      // Notion repeats the header's wait in the body's `additional_data.retry_after`.
      const { retryAfter } = this.#rateLimited;
      return error(response, "rate_limited", { "retry-after": retryAfter }, { retry_after: retryAfter });
    }
    const body = RequestBody.parse(chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
    const cursor = body.start_cursor ?? url.searchParams.get("start_cursor") ?? undefined;

    if (route === "POST /v1/search") {
      const results =
        body.filter && "value" in body.filter && body.filter.value === "data_source" ? this.#dataSources : this.#pages;
      return send(response, 200, this.#list(results, cursor, "page_or_data_source"));
    }
    const page = /^GET \/v1\/pages\/([^/]+)$/.exec(route);
    if (page) return this.#one(response, this.#pages, page[1]);
    const database = /^GET \/v1\/databases\/([^/]+)$/.exec(route);
    if (database) return this.#one(response, this.#databases, database[1]);
    const children = /^GET \/v1\/blocks\/([^/]+)\/children$/.exec(route);
    if (children) {
      const blocks = this.#blocks[children[1] ?? ""];
      if (blocks === undefined) return error(response, "object_not_found");
      return send(response, 200, this.#list(blocks, cursor, "block"));
    }
    const block = /^GET \/v1\/blocks\/([^/]+)$/.exec(route);
    if (block) return this.#one(response, Object.values(this.#blocks).flat(), block[1]);
    const query = /^POST \/v1\/data_sources\/([^/]+)\/query$/.exec(route);
    if (query) {
      const id = query[1];
      if (!this.#dataSources.some((each) => each.id === id)) return error(response, "object_not_found");
      const from = body.filter && "created_time" in body.filter ? body.filter.created_time.on_or_after : undefined;
      let rows = this.#pages.filter(
        (each) => each.parent?.data_source_id === id && (from === undefined || createdTime(each) >= from),
      );
      if (body.sorts !== undefined) rows = rows.toSorted((a, b) => createdTime(a).localeCompare(createdTime(b)));
      const capped = this.#queryCap !== undefined && rows.length > this.#queryCap;
      if (capped) rows = rows.slice(0, this.#queryCap);
      const list = this.#list(rows, cursor, "page_or_data_source");
      const requestStatus = capped
        ? { type: "incomplete", incomplete_reason: "query_result_limit_reached" }
        : { type: "complete" };
      return send(response, 200, { ...list, request_status: requestStatus });
    }
    return send(response, 500, { object: "error", status: 500, code: "internal", message: `FakeNotion: ${route}` });
  }

  #one(response: ServerResponse, objects: RecordedObject[], id: string | undefined): void {
    const found = objects.find((each) => each.id === id);
    if (found) send(response, 200, found);
    else error(response, "object_not_found");
  }

  /** A paginated list, as Notion gives it: the cursor is the index of the next result. */
  #list(results: RecordedObject[], cursor: string | undefined, type: string): Json {
    const start = cursor === undefined ? 0 : Number(cursor);
    const end = start + this.#pageSize;
    return {
      object: "list",
      results: results.slice(start, end),
      next_cursor: end < results.length ? String(end) : null,
      has_more: end < results.length,
      type,
      [type]: {},
    };
  }
}

const createdTime = (object: RecordedObject): string =>
  typeof object.created_time === "string" ? object.created_time : "";

const richText = (text: string): Json => ({
  type: "text",
  text: { content: text, link: null },
  annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: "default" },
  plain_text: text,
  href: null,
});

function send(response: ServerResponse, status: number, body: Json, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

function error(
  response: ServerResponse,
  name: string,
  headers: Record<string, string> = {},
  additionalData: Json = {},
): void {
  const body = ERRORS[name];
  if (!body) throw new Error(`FakeNotion: no recorded error ${name}`);
  const recorded =
    typeof body.additional_data === "object" && body.additional_data !== null ? body.additional_data : {};
  const extra = Object.keys(additionalData).length === 0 ? {} : { additional_data: { ...recorded, ...additionalData } };
  send(response, body.status, { ...body, ...extra }, headers);
}
