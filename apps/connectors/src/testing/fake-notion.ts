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
  sort: z.object({ timestamp: z.literal("last_edited_time"), direction: z.literal("descending") }).optional(),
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
  /** #317: Notion down, the calls matching it answering 503, until the test brings it back. */
  #down: RegExp | undefined;
  /** The searches for edited pages waiting for the test, while it holds them. */
  #editedSearches: (() => void)[] | undefined;
  /** The pages unshared with the integration: they and what is under them answer as missing. */
  readonly #unshared = new Set<string>();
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
   * #317: from now on every call answers 503, as Notion down does, until `comeBack`; or only the calls whose
   * `METHOD /path` matches `routes`.
   */
  goDown(routes = /.*/): this {
    this.#down = routes;
    return this;
  }

  /** #317: Notion answers again. */
  comeBack(): this {
    this.#down = undefined;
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

  /**
   * From now on, the first page of a search for the most recently edited pages, the cycle's look at Notion (#252),
   * waits until `releaseEditedSearches`, and then answers with what Notion holds by then: a test changes Notion while
   * the cycle is known to stand at its start, so the cycle's look, its sweep and its batches all see the change.
   */
  holdEditedSearches(): this {
    this.#editedSearches = [];
    return this;
  }

  /** How many searches for edited pages wait to be released. */
  get heldEditedSearches(): number {
    return this.#editedSearches?.length ?? 0;
  }

  /** The searches held so far go on, and the next ones are no longer held. */
  releaseEditedSearches(): this {
    const held = this.#editedSearches ?? [];
    this.#editedSearches = undefined;
    for (const release of held) release();
    return this;
  }

  /** A row of a table of a database, without blocks, created at `createdTime` and edited now. */
  addRow(row: { id: string; dataSourceId: string; title: string; createdTime: string }): this {
    const table = this.#dataSources.find((each) => each.id === row.dataSourceId);
    const recorded = this.#pages.find((each) => each.parent?.data_source_id === row.dataSourceId);
    if (!table || !recorded) throw new Error(`FakeNotion: no recorded table ${row.dataSourceId} with a row`);
    this.#pages.push({
      ...recorded,
      id: row.id,
      created_time: row.createdTime,
      last_edited_time: this.#now(),
      properties: { Name: { id: "title", type: "title", title: [richText(row.title)] } },
      url: `https://app.notion.com/p/${row.id.replace(/-/g, "")}`,
    });
    this.#blocks[row.id] = [];
    return this;
  }

  /**
   * A page with one paragraph per text: at the top of the workspace (a page past the ceiling of text), or created now
   * under the page `parentId` (#252), which then holds it as a `child_page` block and was edited now, as in Notion.
   */
  addPage(page: { id: string; title: string; paragraphs: string[]; parentId?: string }): this {
    const recorded = this.#pages.find((each) => each.id === ACME.minutes);
    const now = this.#now();
    this.#pages.push({
      ...recorded,
      id: page.id,
      ...(page.parentId === undefined
        ? {}
        : { parent: { type: "page_id", page_id: page.parentId }, created_time: now, last_edited_time: now }),
      properties: { title: { id: "title", type: "title", title: [richText(page.title)] } },
      url: `https://app.notion.com/p/${page.id.replace(/-/g, "")}`,
    });
    this.#blocks[page.id] = page.paragraphs.map((text) => paragraph(page.id, text));
    if (page.parentId !== undefined) this.#adopt(page.parentId, page.id, page.title);
    return this;
  }

  /**
   * #318: `count` pages without blocks at the top of the workspace, each a root, titled `<prefix> <n>` from 1: a
   * workspace of many pages, as one that took the roots' search past the API's wait.
   */
  addTopPages(count: number, prefix: string): this {
    const recorded = this.#pages.find((each) => each.id === ACME.minutes);
    for (let n = 1; n <= count; n++) {
      const id = `70970000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      this.#pages.push({
        ...recorded,
        id,
        properties: { title: { id: "title", type: "title", title: [richText(`${prefix} ${n}`)] } },
        url: `https://app.notion.com/p/${id.replace(/-/g, "")}`,
      });
      this.#blocks[id] = [];
    }
    return this;
  }

  /** The page's text becomes `paragraphs`, edited now (#252); its child pages and databases stay where they are. */
  editPage(id: string, paragraphs: string[]): this {
    const blocks = this.#blocks[id] ?? [];
    const nodes = blocks.filter((block) => block.type === "child_page" || block.type === "child_database");
    this.#blocks[id] = [...paragraphs.map((text) => paragraph(id, text)), ...nodes];
    this.#edit(id);
    return this;
  }

  /** The page goes to the trash, as Notion keeps it there: it still answers, marked `in_trash` (#252). */
  trashPage(id: string): this {
    const page = this.#pages.find((each) => each.id === id);
    if (!page) throw new Error(`FakeNotion: no page ${id}`);
    page.in_trash = true;
    this.#edit(id);
    return this;
  }

  /** The page comes back from the trash, now (#252). */
  restorePage(id: string): this {
    const page = this.#pages.find((each) => each.id === id);
    if (!page) throw new Error(`FakeNotion: no page ${id}`);
    page.in_trash = false;
    this.#edit(id);
    return this;
  }

  /** The page is deleted for good, out of the trash: Notion no longer knows it (#252). */
  deletePage(id: string): this {
    const index = this.#pages.findIndex((each) => each.id === id);
    if (index < 0) throw new Error(`FakeNotion: no page ${id}`);
    this.#pages.splice(index, 1);
    for (const blocks of Object.values(this.#blocks)) {
      const at = blocks.findIndex((block) => block.id === id);
      if (at >= 0) blocks.splice(at, 1);
    }
    return this;
  }

  /**
   * The page is no longer shared with the integration (#252): it and everything under it answer as missing, as Notion
   * does for what the integration cannot see.
   */
  unshare(id: string): this {
    this.#unshared.add(id);
    return this;
  }

  /** The page moves under the page `parentId`, now (#252): both pages and the page itself are edited, as in Notion. */
  movePage(id: string, parentId: string): this {
    const page = this.#pages.find((each) => each.id === id);
    if (!page) throw new Error(`FakeNotion: no page ${id}`);
    const from = typeof page.parent?.page_id === "string" ? page.parent.page_id : undefined;
    let title = "";
    if (from !== undefined) {
      const blocks = this.#blocks[from] ?? [];
      const at = blocks.findIndex((block) => block.id === id);
      const [block] = at >= 0 ? blocks.splice(at, 1) : [];
      const childPage = z.object({ title: z.string() }).safeParse(block?.child_page);
      title = childPage.success ? childPage.data.title : "";
      this.#edit(from);
    }
    page.parent = { type: "page_id", page_id: parentId };
    this.#adopt(parentId, id, title);
    this.#edit(id);
    return this;
  }

  /** Now, to Notion's grain: its times are to the minute. */
  #now(): string {
    const now = new Date();
    now.setUTCSeconds(0, 0);
    return now.toISOString();
  }

  #edit(id: string): void {
    const page = this.#pages.find((each) => each.id === id);
    if (page) page.last_edited_time = this.#now();
  }

  /** The page `parentId` holds the page `id` as a `child_page` block at its end, and was edited now. */
  #adopt(parentId: string, id: string, title: string): void {
    const blocks = this.#blocks[parentId];
    if (blocks === undefined) throw new Error(`FakeNotion: no page ${parentId} to hold a page`);
    blocks.push({
      object: "block",
      id,
      parent: { type: "page_id", page_id: parentId },
      has_children: true,
      in_trash: false,
      type: "child_page",
      child_page: { title },
    });
    this.#edit(parentId);
  }

  /** Whether the integration sees the object: neither it nor a page or database above it was unshared. */
  #visible(id: string | undefined): boolean {
    // #337: the walk up looks each object up by id, so a search over thousands of pages took seconds per page of it.
    if (this.#unshared.size === 0) return true;
    for (let current = id, depth = 0; current !== undefined && depth < 64; depth++) {
      if (this.#unshared.has(current)) return false;
      const object =
        this.#pages.find((each) => each.id === current) ?? this.#databases.find((each) => each.id === current);
      const parent = object?.parent;
      current =
        typeof parent?.page_id === "string"
          ? parent.page_id
          : typeof parent?.database_id === "string"
            ? parent.database_id
            : undefined;
    }
    return true;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const url = new URL(request.url ?? "/", "http://notion");
    const route = `${request.method} ${url.pathname}`;
    this.calls.push(route);
    if (this.#down?.test(route)) return error(response, "service_unavailable");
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
      const held = this.#editedSearches;
      // Only a search's first page: a cycle that looks at Notion is held once.
      if (body.sort !== undefined && cursor === undefined && held !== undefined) {
        await new Promise<void>((release) => held.push(release));
      }
      const all =
        body.filter && "value" in body.filter && body.filter.value === "data_source" ? this.#dataSources : this.#pages;
      let results = all.filter((each) => this.#visible(each.id));
      // #252: the most recently edited first, as the incremental cycle asks.
      if (body.sort !== undefined) results = results.toSorted((a, b) => editedTime(b).localeCompare(editedTime(a)));
      return send(response, 200, this.#list(results, cursor, "page_or_data_source"));
    }
    const page = /^GET \/v1\/pages\/([^/]+)$/.exec(route);
    if (page) return this.#one(response, this.#pages, page[1]);
    const database = /^GET \/v1\/databases\/([^/]+)$/.exec(route);
    if (database) return this.#one(response, this.#databases, database[1]);
    const children = /^GET \/v1\/blocks\/([^/]+)\/children$/.exec(route);
    if (children) {
      const blocks = this.#blocks[children[1] ?? ""];
      if (blocks === undefined || !this.#visible(children[1])) return error(response, "object_not_found");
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
        (each) =>
          each.parent?.data_source_id === id &&
          this.#visible(each.id) &&
          (from === undefined || createdTime(each) >= from),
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
    if (found && this.#visible(found.id)) send(response, 200, found);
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

const editedTime = (object: RecordedObject): string =>
  typeof object.last_edited_time === "string" ? object.last_edited_time : "";

function paragraph(pageId: string, text: string): RecordedObject {
  blockCount += 1;
  return {
    object: "block",
    id: `b10cadd0-0000-4000-8000-${String(blockCount).padStart(12, "0")}`,
    parent: { type: "page_id", page_id: pageId },
    has_children: false,
    in_trash: false,
    type: "paragraph",
    paragraph: { rich_text: [richText(text)], color: "default" },
  };
}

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
