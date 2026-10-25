import { z } from "zod";
import {
  type NotionApi,
  NotionApiError,
  type NotionBlock,
  type NotionDatabase,
  type NotionDataSource,
  type NotionPage,
  type NotionParent,
} from "../ports/notion-api.ts";
import { guardedRequest, NoAnswer } from "./guarded-request.ts";

export type HttpNotionApiOptions = {
  url: string;
  /** The `Notion-Version` of every call, fixed in the configuration (`CONNECTORS_NOTION_VERSION`). */
  version: string;
  /** The Connection's access token, read from the vault: never logged nor put in an error. */
  token: string;
  /** The least time between two calls of this client: Notion allows about three a second per Connection. */
  minIntervalMs: number;
  /** How many times one call waits out a 429 before it gives up as rate limited. */
  maxRateLimitWaits: number;
  /**
   * The longest wait of a 429 the client sleeps itself. A longer one, or one past `maxRateLimitWaits`, gives up as rate
   * limited with the wait Notion asked, for the sync's workflow to sleep instead of holding an activity.
   */
  maxInlineWaitMs: number;
  timeoutMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /**
   * #316: runs before each request leaves, a repetition after a 429 and a redirect included (`guardedRequest`); what it
   * throws ends the call before anything is sent, as the sync's check that its Connection was not removed meanwhile.
   */
  beforeEachCall: () => Promise<void>;
  /** Counts each answer of Notion by result (`agora.notion.calls`). */
  recordCall: (result: "ok" | "rate_limited" | "unauthorized" | "not_found" | "unavailable") => void;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * Notion's public API over HTTP (#251), with one Connection's token, at the configured version. Calls from one client
 * are spaced by `minIntervalMs`; a 429 waits what `Retry-After` says and calls again, up to `maxInlineWaitMs`. Notion's answer is read as the
 * port's types after a check of its envelope; a field the connector does not know is left alone.
 */
export function createHttpNotionApi(options: HttpNotionApiOptions): NotionApi {
  const base = options.url.replace(/\/+$/, "");
  let nextSlot = 0;

  async function waitForSlot(): Promise<void> {
    const now = options.now();
    const start = Math.max(now, nextSlot);
    nextSlot = start + options.minIntervalMs;
    if (start > now) await options.sleep(start - now);
  }

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Record<string, unknown>> {
    for (let waits = 0; ; waits++) {
      await waitForSlot();
      let response: Response;
      try {
        response = await guardedRequest(`${base}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${options.token}`,
            "notion-version": options.version,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(options.timeoutMs),
          beforeEachCall: options.beforeEachCall,
        });
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
        options.recordCall("unavailable");
        throw new NotionApiError("unavailable", `Notion did not answer ${method} ${path}`);
      }
      const json: unknown = await response.json().catch(() => null);
      if (response.ok && isRecord(json)) {
        options.recordCall("ok");
        return json;
      }
      const code = isRecord(json) && typeof json.code === "string" ? json.code : "unknown";
      if (response.status === 429) {
        options.recordCall("rate_limited");
        const waitMs = retryAfterMs(response, json);
        if (waits >= options.maxRateLimitWaits || waitMs > options.maxInlineWaitMs) {
          throw new NotionApiError("rate_limited", `Notion is still rate limiting ${method} ${path}`, waitMs);
        }
        await options.sleep(waitMs);
        continue;
      }
      if (response.status === 401) {
        options.recordCall("unauthorized");
        throw new NotionApiError("unauthorized", `Notion refused the Connection's token (${code})`);
      }
      // 403 `restricted_resource` and 404 `object_not_found`: not shared with the integration, or gone. A 400
      // `validation_error` on an object is one the API cannot read, such as a linked database (as in Dust).
      if (response.status === 403 || response.status === 404 || code === "validation_error") {
        options.recordCall("not_found");
        throw new NotionApiError("not_found", `Notion gave no object for ${method} ${path} (${code})`);
      }
      if (response.status >= 500) {
        options.recordCall("unavailable");
        throw new NotionApiError("unavailable", `Notion answered ${response.status} ${code}`);
      }
      // Any other refusal is a call of ours Notion does not take, such as a version it does not know: a bug.
      throw new Error(`Notion refused ${method} ${path}: ${response.status} ${code}`);
    }
  }

  /** Notion's answer in the port's shape; one that is not is an API that changed under the fixed version. */
  function read<T>(schema: z.ZodType<T>, answer: Record<string, unknown>, path: string): T {
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new Error(`Notion answered ${path} in a shape the connector does not read`);
    return parsed.data;
  }
  const listOf = <T>(item: z.ZodType<T>) =>
    z.object({ results: z.array(item), next_cursor: z.string().nullable().catch(null), has_more: z.boolean() });
  // Notion marks every page of a query it cut at its limit of results (10,000 per query) as `incomplete`.
  const QueryAnswerSchema = listOf(NotionPageSchema).extend({
    request_status: z.object({ type: z.string() }).catch({ type: "complete" }),
  });
  const page = (cursor: string | undefined) => (cursor === undefined ? {} : { start_cursor: cursor });
  const children = (cursor: string | undefined) =>
    new URLSearchParams({ page_size: "100", ...(cursor === undefined ? {} : { start_cursor: cursor }) });

  return {
    async search(kind, cursor) {
      const body = { filter: { property: "object", value: kind }, page_size: 100, ...page(cursor) };
      const item = kind === "page" ? NotionPageSchema : NotionDataSourceSchema;
      return read(listOf<NotionPage | NotionDataSource>(item), await call("POST", "/v1/search", body), "/v1/search");
    },
    async searchEditedPages(cursor) {
      const body = {
        filter: { property: "object", value: "page" },
        sort: { timestamp: "last_edited_time", direction: "descending" },
        page_size: 100,
        ...page(cursor),
      };
      return read(listOf(NotionPageSchema), await call("POST", "/v1/search", body), "/v1/search");
    },
    async page(pageId) {
      const path = `/v1/pages/${encodeURIComponent(pageId)}`;
      return read(NotionPageSchema, await call("GET", path), path);
    },
    async database(databaseId) {
      const path = `/v1/databases/${encodeURIComponent(databaseId)}`;
      return read(NotionDatabaseSchema, await call("GET", path), path);
    },
    async block(blockId) {
      const path = `/v1/blocks/${encodeURIComponent(blockId)}`;
      return read(NotionBlockSchema, await call("GET", path), path);
    },
    async blockChildren(blockId, cursor) {
      const path = `/v1/blocks/${encodeURIComponent(blockId)}/children`;
      return read(listOf(NotionBlockSchema), await call("GET", `${path}?${children(cursor)}`), path);
    },
    async queryDataSource(dataSourceId, options) {
      const path = `/v1/data_sources/${encodeURIComponent(dataSourceId)}/query`;
      const from = options.createdOnOrAfter;
      const body = {
        page_size: 100,
        result_type: "page",
        // By creation time, so a query cut at Notion's limit goes on from the last row it gave (read.ts).
        sorts: [{ timestamp: "created_time", direction: "ascending" }],
        ...(from === undefined ? {} : { filter: { timestamp: "created_time", created_time: { on_or_after: from } } }),
        ...page(options.cursor),
      };
      const answer = read(QueryAnswerSchema, await call("POST", path, body), path);
      return { ...answer, incomplete: answer.request_status.type === "incomplete" };
    },
  };
}

/** What Notion asks to wait, in seconds: the `Retry-After` header, or its copy in the error's `additional_data`. */
function retryAfterMs(response: Response, json: unknown): number {
  const fromBody = isRecord(json) && isRecord(json.additional_data) ? json.additional_data.retry_after : undefined;
  const seconds = Number(response.headers.get("retry-after") ?? fromBody);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000;
}

// The part of Notion's objects the connector reads (ports/notion-api.ts); the fields it does not know stay as they
// came, so a block or a property of a type added later still parses.

const RichTextSchema = z.array(z.looseObject({ plain_text: z.string() })).catch([]);

const ParentSchema: z.ZodType<NotionParent> = z.union([
  z.looseObject({ type: z.literal("workspace") }).transform(() => ({ type: "workspace" as const })),
  z
    .looseObject({ type: z.literal("page_id"), page_id: z.string() })
    .transform((parent) => ({ type: "page_id" as const, page_id: parent.page_id })),
  z
    .looseObject({ type: z.literal("data_source_id"), data_source_id: z.string(), database_id: z.string() })
    .transform((parent) => ({
      type: "data_source_id" as const,
      data_source_id: parent.data_source_id,
      database_id: parent.database_id,
    })),
  z
    .looseObject({ type: z.literal("database_id"), database_id: z.string() })
    .transform((parent) => ({ type: "database_id" as const, database_id: parent.database_id })),
  z
    .looseObject({ type: z.literal("block_id"), block_id: z.string() })
    .transform((parent) => ({ type: "block_id" as const, block_id: parent.block_id })),
  z.unknown().transform(() => ({ type: "other" as const })),
]);

const NotionPageSchema: z.ZodType<NotionPage> = z.looseObject({
  object: z.literal("page"),
  id: z.string(),
  parent: ParentSchema,
  properties: z.record(z.string(), z.looseObject({ type: z.string() })),
  url: z.string().nullable().catch(null),
  created_time: z.string(),
  last_edited_time: z.string(),
  in_trash: z.boolean().catch(false),
});

const NotionDataSourceSchema: z.ZodType<NotionDataSource> = z.looseObject({
  object: z.literal("data_source"),
  id: z.string(),
  title: RichTextSchema,
  parent: ParentSchema,
  database_parent: ParentSchema,
});

const NotionDatabaseSchema: z.ZodType<NotionDatabase> = z.looseObject({
  object: z.literal("database"),
  id: z.string(),
  title: RichTextSchema,
  parent: ParentSchema,
  data_sources: z.array(z.looseObject({ id: z.string(), name: z.string().catch("") })).catch([]),
  url: z.string().nullable().catch(null),
  last_edited_time: z.string(),
  in_trash: z.boolean().catch(false),
});

const NotionBlockSchema: z.ZodType<NotionBlock> = z.looseObject({
  object: z.literal("block"),
  id: z.string(),
  type: z.string(),
  has_children: z.boolean(),
  parent: ParentSchema,
});
