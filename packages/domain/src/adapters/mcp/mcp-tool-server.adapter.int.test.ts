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
