import { afterEach, expect, it } from "vitest";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { createMcpToolServer } from "./mcp-tool-server.ts";

// #382: the client of the Tools, the official MCP client over Streamable HTTP, against a fake Linear on the network.

const TOKEN = "lin_api_dedicated-account";
let linear: FakeLinearMcpServer | undefined;

afterEach(async () => {
  await linear?.close();
  linear = undefined;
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
