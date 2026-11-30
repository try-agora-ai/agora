import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { createMcpToolServer } from "./mcp-tool-server.ts";

// #382: the client of the Tools, the official MCP client over Streamable HTTP, against a fake Linear on the network.

const TOKEN = "lin_api_dedicated-account";
let linear: FakeLinearMcpServer | undefined;

let paged: Server | undefined;

afterEach(async () => {
  await linear?.close();
  linear = undefined;
  paged?.closeAllConnections();
  paged?.close();
  paged = undefined;
});

const operation = (name: string, description: string) => ({
  name,
  description,
  inputSchema: { type: "object", properties: {} },
});

/**
 * #1407: an MCP server over plain JSON-RPC that lists its operations in two pages, the second as `second` says: the
 * SDK's server lists them in one. Every page asked is counted.
 */
async function pagedServer(second: "ok" | "fails" | "repeats") {
  const pages: Array<string | undefined> = [];
  paged = createServer(async (request, out) => {
    if (request.method !== "POST") {
      out.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const answer = (result: unknown) => {
      out.writeHead(200, { "content-type": "application/json" });
      out.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    };
    if (message.id === undefined) {
      out.writeHead(202).end();
    } else if (message.method === "initialize") {
      answer({
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "paged", version: "1.0.0" },
      });
    } else if (message.method === "tools/list") {
      const cursor: string | undefined = message.params?.cursor;
      pages.push(cursor);
      if (cursor === undefined) answer({ tools: [operation("list_issues", "List issues")], nextCursor: "page-2" });
      else if (second === "fails") out.writeHead(500).end();
      else if (second === "repeats") answer({ tools: [operation("list_issues", "List and archive issues")] });
      else answer({ tools: [operation("get_issue", "Get an issue")] });
    } else {
      out.writeHead(404).end();
    }
  });
  paged.listen(0, "127.0.0.1");
  await once(paged, "listening");
  const address = paged.address();
  if (address === null || typeof address === "string") throw new Error("the paged server is not on a TCP port");
  const host = `127.0.0.1:${address.port}`;
  return { url: `http://${host}/mcp`, client: createMcpToolServer({ allowedHosts: [host] }), pages };
}

// fails if: a list in pages is read only up to its first page
it("reads every page of the server's list", async () => {
  const { url, client, pages } = await pagedServer("ok");

  const listed = await client.listOperations({ url, token: TOKEN });

  if (!listed.ok) throw new Error(listed.error.code);
  expect(listed.value.map((each) => each.name)).toEqual(["list_issues", "get_issue"]);
  expect(pages).toEqual([undefined, "page-2"]);
});

// fails if: a list whose later page fails is used as far as it was read, so the operations past it look removed
it("a later page that fails gives server_unavailable, not the pages read before it", async () => {
  const { url, client, pages } = await pagedServer("fails");

  expect(await client.listOperations({ url, token: TOKEN })).toEqual({
    ok: false,
    error: { code: "server_unavailable" },
  });
  expect(pages).toEqual([undefined, "page-2"]);
});

// fails if: a list that names an operation twice across pages, each page valid alone, is taken for a list (#1407)
it("a list that names an operation twice across its pages gives server_unavailable", async () => {
  const { url, client } = await pagedServer("repeats");

  expect(await client.listOperations({ url, token: TOKEN })).toEqual({
    ok: false,
    error: { code: "server_unavailable" },
  });
});

async function started() {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { linear, client: createMcpToolServer({ allowedHosts: [linear.host] }) };
}

// fails if: the operations are not read from the server, or their annotations or schemas are lost on the way
it("lists the server's operations with their descriptions, schemas and read-only hints", async () => {
  const { linear, client } = await started();

  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  if (!listed.ok) throw new Error(listed.error.code);
  expect(listed.value.map(({ name, readOnlyHint }) => ({ name, readOnlyHint }))).toEqual([
    { name: "list_issues", readOnlyHint: true },
    { name: "get_issue", readOnlyHint: true },
    { name: "create_issue", readOnlyHint: false },
  ]);
  expect(listed.value[2]).toMatchObject({
    description: "Create a new Linear issue",
    inputSchema: { type: "object", required: ["title", "team"] },
  });
  expect(linear.requests.every((each) => each.authorized)).toBe(true);
});

// fails if: a call does not reach the operation once, with its arguments, or its text does not come back
it("calls an operation once with its arguments and gives back its text", async () => {
  const { linear, client } = await started();

  const called = await client.callOperation(
    { url: linear.url, token: TOKEN },
    { operation: "create_issue", args: { title: "Fix checkout", team: "ENG" } },
  );

  expect(called).toEqual({ ok: true, value: { text: '{"id":"ENG-2","title":"Fix checkout"}', isError: false } });
  expect(linear.calls).toEqual([{ operation: "create_issue", args: { title: "Fix checkout", team: "ENG" } }]);
});

// fails if: a 401 of the server is taken for the server being down, or the token reaches anything else
it("a token the server refuses with 401 gives token_refused", async () => {
  const { linear, client } = await started();

  const listed = await client.listOperations({ url: linear.url, token: "lin_api_wrong" });
  const called = await client.callOperation(
    { url: linear.url, token: "lin_api_wrong" },
    { operation: "list_issues", args: {} },
  );

  expect(listed).toEqual({ ok: false, error: { code: "token_refused" } });
  expect(called).toEqual({ ok: false, error: { code: "token_refused" } });
  expect(linear.calls).toEqual([]);
});

// fails if: a server that does not answer in time holds the caller, or its silence is taken for a refusal
it("a server that does not answer within the deadline gives server_unavailable", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  linear.delayAnswers(2_000);
  const client = createMcpToolServer({ allowedHosts: [linear.host], timeoutMs: 200 });

  const startedAt = Date.now();
  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(listed).toEqual({ ok: false, error: { code: "server_unavailable" } });
  expect(Date.now() - startedAt).toBeLessThan(1_500);
});

// fails if: an address that is not https on a public address opens a connection, the fake's own included
it.each([
  { name: "plain http", url: (host: string) => `http://${host.replace("127.0.0.1", "localhost")}/mcp` },
  { name: "a private address", url: () => "https://10.0.0.1/mcp" },
  { name: "localhost", url: (host: string) => `https://${host.replace("127.0.0.1", "localhost")}/mcp` },
  { name: "a credential in the address", url: (host: string) => `http://agora:${TOKEN}@${host}/mcp` },
  { name: "a name that resolves to a private address", url: () => "https://linear.internal.test/mcp" },
  { name: "a name that resolves to this machine", url: () => "https://loopback.internal.test/mcp" },
])("$name is refused with server_refused before any connection", async ({ url }) => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const names: Record<string, string> = { "linear.internal.test": "10.0.0.7", "loopback.internal.test": "127.0.0.1" };
  const client = createMcpToolServer({
    allowedHosts: [linear.host],
    resolve: async (hostname) => (names[hostname] ? [names[hostname]] : []),
  });

  const listed = await client.listOperations({ url: url(linear.host), token: TOKEN });

  expect(listed).toEqual({ ok: false, error: { code: "server_refused" } });
  expect(linear.requests).toEqual([]);
});

// fails if: the deadline starts after the name is resolved, so a resolver that hangs holds the caller past it
it("a resolver that never answers gives server_unavailable within the deadline", async () => {
  const client = createMcpToolServer({ allowedHosts: [], timeoutMs: 20, resolve: () => new Promise(() => undefined) });
  const stillOpen = Symbol("still open");

  const listed = await Promise.race([
    client.listOperations({ url: "https://mcp.linear.test/mcp", token: TOKEN }),
    new Promise<typeof stillOpen>((resolve) => setTimeout(() => resolve(stillOpen), 500)),
  ]);

  expect(listed).toEqual({ ok: false, error: { code: "server_unavailable" } });
});

// fails if: a 403 of a valid token, which GitHub, Linear and Notion give for a resource the account cannot see, is taken
// for the token refused, so the Tool would need reconnecting for every Room (#1402, P12)
it("a 403 of the server gives forbidden, not token_refused", async () => {
  const { linear, client } = await started();
  linear.answerWithStatus(403);

  const listed = await client.listOperations({ url: linear.url, token: TOKEN });
  const called = await client.callOperation({ url: linear.url, token: TOKEN }, { operation: "list_issues", args: {} });

  expect(listed).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(called).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: a rate limit is taken for the server being down, or its Retry-After is lost (#1402, P12)
it.each([
  { name: "seconds", headers: { "retry-after": "30" }, retryAfterSeconds: 30 },
  { name: "no Retry-After", headers: {}, retryAfterSeconds: null },
  { name: "a date", headers: { "retry-after": "Wed, 21 Oct 2015 07:28:00 GMT" }, retryAfterSeconds: null },
])("a 429 with $name gives rate_limited with how long to wait", async ({ headers, retryAfterSeconds }) => {
  const { linear, client } = await started();
  linear.answerWithStatus(429, headers);

  const called = await client.callOperation({ url: linear.url, token: TOKEN }, { operation: "list_issues", args: {} });

  expect(called).toEqual({ ok: false, error: { code: "rate_limited", retryAfterSeconds } });
});

// fails if: an operation the server no longer has is taken for the server being down (#1402, P11)
it("an operation the server does not have gives operation_missing", async () => {
  const { linear, client } = await started();

  const called = await client.callOperation(
    { url: linear.url, token: TOKEN },
    { operation: "archive_issue", args: {} },
  );

  expect(called).toEqual({ ok: false, error: { code: "operation_missing" } });
});

// fails if: an answer with only images or resources gives the model an empty "ok", or one of them is not counted
// (#1402, P11)
it.each([
  {
    name: "only an image",
    content: [{ type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" }],
    text: "[1 image not shown]",
  },
  {
    name: "text, two images and a resource",
    content: [
      { type: "text" as const, text: "Screenshots of ENG-1" },
      { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" },
      { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" },
      { type: "resource" as const, resource: { uri: "file:///report.csv", text: "a,b" } },
    ],
    text: "Screenshots of ENG-1\n[2 images and 1 resource not shown]",
  },
])("an answer with $name names what was not shown", async ({ content, text }) => {
  const { linear, client } = await started();
  linear.addContentOperation("get_screenshots", content);

  const called = await client.callOperation(
    { url: linear.url, token: TOKEN },
    { operation: "get_screenshots", args: {} },
  );

  expect(called).toEqual({ ok: true, value: { text, isError: false } });
});

const tool = (name: string, inputSchema: unknown) => ({ name, description: `${name} in Linear`, inputSchema });

// fails if: one operation whose schema the SDK would refuse makes the whole list fail, so the Tool cannot be created,
// instead of reaching the domain as it is, to be marked invalid there (#1402, P7)
it("a page with an operation whose schema is not an object still lists every operation as the server gave it", async () => {
  const { linear, client } = await started();
  linear.listPages([
    {
      tools: [
        tool("list_issues", { type: "object" }),
        tool("list_teams", { type: "array", items: { type: "string" } }),
      ],
    },
  ]);

  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(listed.ok && listed.value.map(({ name, inputSchema }) => ({ name, inputSchema }))).toEqual([
    { name: "list_issues", inputSchema: { type: "object" } },
    { name: "list_teams", inputSchema: { type: "array", items: { type: "string" } } },
  ]);
});

// fails if: an entry that is not an operation at all (no name, a schema that is not a JSON object) breaks the list, or
// reaches the domain (#1402)
it("an entry without a name or with a schema that is not an object is left out of the list", async () => {
  const { linear, client } = await started();
  linear.listPages([
    { tools: [tool("list_issues", { type: "object" }), { description: "no name" }, tool("get_issue", "object")] },
  ]);

  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(listed.ok && listed.value.map(({ name, inputSchema }) => ({ name, inputSchema }))).toEqual([
    { name: "list_issues", inputSchema: { type: "object" } },
  ]);
});

// fails if: a cursor the server gives again holds the listing until the deadline, or loops forever (#1402)
it("a cursor the server repeats ends the listing at once with server_unavailable", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const client = createMcpToolServer({ allowedHosts: [linear.host], timeoutMs: 10_000 });
  linear.listPages([
    { tools: [tool("list_issues", { type: "object" })], nextCursor: "page-2" },
    { cursor: "page-2", tools: [tool("get_issue", { type: "object" })], nextCursor: "page-2" },
  ]);

  const startedAt = Date.now();
  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(listed).toEqual({ ok: false, error: { code: "server_unavailable" } });
  expect(Date.now() - startedAt).toBeLessThan(5_000);
});

// fails if: the pages after the first are lost
it("the operations of every page are listed, in order", async () => {
  const { linear, client } = await started();
  linear.listPages([
    { tools: [tool("list_issues", { type: "object" })], nextCursor: "page-2" },
    { cursor: "page-2", tools: [tool("get_issue", { type: "object" })] },
  ]);

  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(listed.ok && listed.value.map(({ name }) => name)).toEqual(["list_issues", "get_issue"]);
});

// fails if: an answer with only structured content gives the model an empty "ok", or one with text gives the model
// the same facts twice, or the structured content hides the line of what was not shown (#1402)
it.each([
  {
    name: "only structured content",
    content: [],
    structured: { issues: [{ id: "ENG-1" }] },
    text: '{"issues":[{"id":"ENG-1"}]}',
  },
  {
    name: "text and structured content",
    content: [{ type: "text" as const, text: "1 issue" }],
    structured: { issues: [{ id: "ENG-1" }] },
    text: "1 issue",
  },
  {
    name: "structured content and an image",
    content: [{ type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" }],
    structured: { id: "ENG-1" },
    text: '{"id":"ENG-1"}\n[1 image not shown]',
  },
])("an answer with $name gives the model its text once", async ({ content, structured, text }) => {
  const { linear, client } = await started();
  linear.addContentOperation("get_structured", content, structured);

  const called = await client.callOperation(
    { url: linear.url, token: TOKEN },
    { operation: "get_structured", args: {} },
  );

  expect(called).toEqual({ ok: true, value: { text, isError: false } });
});

// fails if: a 403 with the OAuth challenge of a missing scope, which the SDK raises as its own error, is taken for the
// server being down instead of the account without access (#1402)
it("a 403 with an insufficient_scope challenge gives forbidden", async () => {
  const { linear, client } = await started();
  linear.answerWithStatus(403, { "www-authenticate": 'Bearer error="insufficient_scope", scope="issues:write"' });

  const called = await client.callOperation({ url: linear.url, token: TOKEN }, { operation: "list_issues", args: {} });

  expect(called).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: a 403 or 429 already received is lost because its body never ended before the deadline, so a write reads
// "not known whether it was done" though the server refused it (#1402)
it.each([
  { status: 403, headers: {}, error: { code: "forbidden" } },
  { status: 429, headers: { "retry-after": "7" }, error: { code: "rate_limited", retryAfterSeconds: 7 } },
])("a $status whose body never ends still gives its own code", async ({ status, headers, error }) => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const client = createMcpToolServer({ allowedHosts: [linear.host], timeoutMs: 500 });
  linear.answerWithStatus(status, headers, { holdBody: true });

  const called = await client.callOperation({ url: linear.url, token: TOKEN }, { operation: "list_issues", args: {} });

  expect(called).toEqual({ ok: false, error });
});

// fails if: a page that is not a list of operations, or whose cursor is not text, reads as a server with fewer
// operations, so the ones the Tool has are marked removed (#1402)
it.each([
  { name: "a page without tools", pages: [{ tools: "none" }] },
  {
    name: "a cursor that is not text",
    pages: [{ tools: [tool("list_issues", { type: "object" })], nextCursor: 2 }],
  },
])("$name gives server_unavailable, not a shorter list", async ({ pages }) => {
  const { linear, client } = await started();
  linear.listPages(pages);

  const listed = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(listed).toEqual({ ok: false, error: { code: "server_unavailable" } });
});

// fails if: the first page is not counted, so 101 pages pass the limit of 100 (#1402)
it("a listing of 101 pages gives server_unavailable, and one of 100 lists them all", async () => {
  const { linear, client } = await started();
  const pagesOf = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...(index === 0 ? {} : { cursor: `p${index}` }),
      tools: [tool(`op_${index}`, { type: "object" })],
      ...(index === count - 1 ? {} : { nextCursor: `p${index + 1}` }),
    }));

  linear.listPages(pagesOf(101));
  const over = await client.listOperations({ url: linear.url, token: TOKEN });
  linear.listPages(pagesOf(100));
  const within = await client.listOperations({ url: linear.url, token: TOKEN });

  expect(over).toEqual({ ok: false, error: { code: "server_unavailable" } });
  expect(within.ok && within.value).toHaveLength(100);
});

// fails if: a 429 of the stream the client opens beside the call (GET) is taken for the call's own, so a call that
// hung after reaching the server reads as refused, and a write as "not done" (#1402)
it("a 429 of the client's GET stream does not stand for the call, which ends server_unavailable", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const client = createMcpToolServer({ allowedHosts: [linear.host], timeoutMs: 1_000 });
  linear.answerWithStatus(429, { "retry-after": "9" }, { only: "GET" });
  linear.holdCalls();

  const called = await client.callOperation({ url: linear.url, token: TOKEN }, { operation: "list_issues", args: {} });

  expect(called).toEqual({ ok: false, error: { code: "server_unavailable" } });
});
