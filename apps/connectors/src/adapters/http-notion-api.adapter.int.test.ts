import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { NotionApiError } from "../ports/notion-api.ts";
import { ACME, FakeNotion, NOTION_VERSION } from "../testing/fake-notion.ts";
import { createHttpNotionApi } from "./http-notion-api.ts";

// #251: Notion's API over HTTP, at the version of the configuration, within Notion's limit of requests.

const TOKEN = "secret_notion_token_of_the_connection";

/** The code of a failure of the client, or undefined when it failed otherwise. */
const codeOf = (error: unknown) => (error instanceof NotionApiError ? error.code : undefined);

let notion: FakeNotion;
beforeEach(async () => {
  notion = await new FakeNotion({ token: TOKEN, pageSize: 2 }).start();
});
afterEach(() => notion.close());

/** A client whose waits are recorded instead of slept, on a clock that does not move. */
function client(options: { token?: string; minIntervalMs?: number; maxRateLimitWaits?: number } = {}) {
  const waits: number[] = [];
  const results: string[] = [];
  const api = createHttpNotionApi({
    url: `${notion.url}/`,
    version: NOTION_VERSION,
    token: options.token ?? TOKEN,
    minIntervalMs: options.minIntervalMs ?? 0,
    maxRateLimitWaits: options.maxRateLimitWaits ?? 5,
    maxInlineWaitMs: 10_000,
    timeoutMs: 5_000,
    now: () => 0,
    sleep: async (ms) => {
      waits.push(ms);
    },
    recordCall: (result) => results.push(result),
    beforeEachCall: () => Promise.resolve(),
  });
  return { api, waits, results };
}

// fails if: the version is not sent, a list is not read past its first page, or a row is not read through its table
it("reads pages, blocks and the rows of a database at the configured version, following the cursors", async () => {
  const { api, results } = client();

  const first = await api.search("page");
  const second = await api.search("page", first.next_cursor ?? undefined);
  const tables = await api.search("data_source");
  const handbook = await api.blockChildren(ACME.handbook);
  const tasks = await api.database(ACME.tasks);
  const rows = await api.queryDataSource(tasks.data_sources[0]?.id ?? "", {});

  expect([first.results.length, first.has_more, second.results.length]).toEqual([2, true, 2]);
  expect(tables.results.map((table) => table.object)).toEqual(["data_source", "data_source"]);
  expect(handbook.results.map((block) => block.type)).toEqual(["paragraph", "heading_1"]);
  expect(rows.results.map((row) => row.id)).toEqual([ACME.beta, ACME.designer]);
  expect((await api.page(ACME.beta)).properties.Status).toMatchObject({ type: "status" });
  expect(notion.calls).toEqual([
    "POST /v1/search",
    "POST /v1/search",
    "POST /v1/search",
    `GET /v1/blocks/${ACME.handbook}/children`,
    `GET /v1/databases/${ACME.tasks}`,
    "POST /v1/data_sources/1a2b3c4d-0d51-4000-8000-000000000d51/query",
    `GET /v1/pages/${ACME.beta}`,
  ]);
  expect(results).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
});

// fails if: two calls go out closer than Notion's limit allows
it("spaces the calls by the minimum interval", async () => {
  const { api, waits } = client({ minIntervalMs: 350 });

  await api.page(ACME.handbook);
  await api.page(ACME.holidays);
  await api.page(ACME.regional);

  expect(waits).toEqual([350, 700]);
});

// fails if: a 429 is not waited for as Notion asks, or loses the call
it("a 429 waits the Retry-After and calls again, and gives up as rate limited after the most waits", async () => {
  const { api, waits, results } = client({ maxRateLimitWaits: 2 });
  notion.rateLimitNext(2, 3);

  expect((await api.page(ACME.handbook)).id).toBe(ACME.handbook);
  expect(waits).toEqual([3_000, 3_000]);
  expect(results).toEqual(["rate_limited", "rate_limited", "ok"]);

  notion.rateLimitNext(3, 1);
  const refused = await api.page(ACME.handbook).catch((error: unknown) => error);
  expect(codeOf(refused)).toBe("rate_limited");
});

// fails if: a refused token, a missing object or Notion down is told as another failure, or the token is in the error
it("tells apart the token refused, the object not found and Notion down, without the token in the error", async () => {
  const refused = await client({ token: "secret_wrong_token" })
    .api.page(ACME.handbook)
    .catch((error: unknown) => error);
  const missing = await client()
    .api.page("00000000-0000-4000-8000-000000000000")
    .catch((error: unknown) => error);
  const url = notion.url;
  await notion.close();
  const down = await createHttpNotionApi({
    url,
    version: NOTION_VERSION,
    token: TOKEN,
    minIntervalMs: 0,
    maxRateLimitWaits: 1,
    maxInlineWaitMs: 10_000,
    timeoutMs: 5_000,
    now: () => 0,
    sleep: () => Promise.resolve(),
    recordCall: () => undefined,
    beforeEachCall: () => Promise.resolve(),
  })
    .page(ACME.handbook)
    .catch((error: unknown) => error);
  notion = await new FakeNotion({ token: TOKEN }).start();

  expect([refused, missing, down].map(codeOf)).toEqual(["unauthorized", "not_found", "unavailable"]);
  expect(String(refused instanceof Error ? refused.message : refused)).not.toContain("secret_wrong_token");
});

// fails if: the fake's 429 tells two different waits, in its header and in its body, which Notion never does
it("the fake Notion's 429 repeats in its body the wait of its Retry-After", async () => {
  notion.rateLimitNext(1, 2);

  const response = await fetch(`${notion.url}/v1/pages/${ACME.handbook}`, {
    headers: { authorization: `Bearer ${TOKEN}`, "notion-version": NOTION_VERSION },
  });
  const body = z
    .looseObject({ additional_data: z.looseObject({ retry_after: z.string() }) })
    .parse(await response.json());

  expect([response.status, response.headers.get("retry-after"), body.additional_data.retry_after]).toEqual([
    429,
    "2",
    "2",
  ]);
});

// fails if: the incremental cycle's search does not ask Notion for the most recently edited pages first (#252), so a
// cycle that stops at its cursor misses an edit further down the list
it("asks for the pages the most recently edited first, following the cursors", async () => {
  const { api } = client();
  notion.editPage(ACME.regional, ["Carnival is a holiday in Rio."]);

  const first = await api.searchEditedPages();
  const second = await api.searchEditedPages(first.next_cursor ?? undefined);

  expect(first.results.map((page) => page.id)).toEqual([ACME.regional, ACME.handbook]);
  expect(second.results.map((page) => page.object)).toEqual(["page", "page"]);
  expect(notion.calls).toEqual(["POST /v1/search", "POST /v1/search"]);
});
