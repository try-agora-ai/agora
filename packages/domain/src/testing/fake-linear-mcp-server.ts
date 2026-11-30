import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";

// #382: a fake of Linear's remote MCP server (https://linear.app/docs/mcp), on the network of the test, for the client
// of the Tools and everything after it in the epic (#4): the integration of the adapter and of the routes, the workflow,
// the end to end and the automated demonstration. It speaks MCP over Streamable HTTP through the official server, wants
// the token it was given as a bearer, and counts every HTTP request it received, so a test can assert that a refused
// address reached it with nothing.

type Operation = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean;
  answer: (args: Record<string, unknown>) => string;
};

const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** The three operations of the epic's demonstration, annotated as Linear annotates them. */
const LINEAR_OPERATIONS: Operation[] = [
  {
    name: "list_issues",
    description: "List issues in the user's Linear workspace",
    inputSchema: object({ query: { type: "string" }, team: { type: "string" } }, []),
    readOnlyHint: true,
    answer: () => JSON.stringify([{ id: "ENG-1", title: "Checkout fails on Safari" }]),
  },
  {
    name: "get_issue",
    description: "Retrieve a Linear issue by its id",
    inputSchema: object({ id: { type: "string" } }, ["id"]),
    readOnlyHint: true,
    answer: (args) => JSON.stringify({ id: args.id, title: "Checkout fails on Safari", state: "Todo" }),
  },
  {
    name: "create_issue",
    description: "Create a new Linear issue",
    inputSchema: object({ title: { type: "string" }, team: { type: "string" } }, ["title", "team"]),
    readOnlyHint: false,
    answer: (args) => JSON.stringify({ id: "ENG-2", title: args.title }),
  },
];

export type FakeLinearMcpServer = {
  /** The server's address, `http://127.0.0.1:<port>/mcp`, and its host, to allow in TOOL_SERVER_ALLOWED_HOSTS. */
  url: string;
  host: string;
  /** Every HTTP request received, whatever it was; never with the token. */
  readonly requests: Array<{ method: string; authorized: boolean }>;
  /** Each call of an operation that reached it with the right token, with its arguments. */
  readonly calls: Array<{ operation: string; args: Record<string, unknown> }>;
  /** The server takes `token` from now on, and refuses the one before. */
  acceptToken(token: string): void;
  /** The server offers one more operation from now on, as Linear's does when it adds one. */
  addOperation(name: string, readOnlyHint: boolean): void;
  /** #1407: the operation `name` is described as `description` from now on, as a server that changes what it does. */
  describeOperation(name: string, description: string): void;
  /** #1407: the server stops offering `name`, and `restoreOperation` offers it again as it was. */
  removeOperation(name: string): void;
  restoreOperation(name: string): void;
  /** The server holds every answer `ms` before giving it, as a server that does not answer in time. */
  delayAnswers(ms: number): void;
  close(): Promise<void>;
};

async function toRequest(request: IncomingMessage, url: string): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) for (const each of value) headers.append(name, each);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return new Request(url, {
    method: request.method ?? "GET",
    headers,
    ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
  });
}

async function send(response: Response, out: ServerResponse): Promise<void> {
  out.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) for await (const chunk of response.body) out.write(chunk);
  out.end();
}

/** Starts the fake Linear on a free port of this machine, taking `token`. */
export async function startFakeLinearMcpServer(token: string): Promise<FakeLinearMcpServer> {
  let accepted = token;
  let delayMs = 0;
  const operations = [...LINEAR_OPERATIONS];
  const removed = new Map<string, Operation>();
  const requests: FakeLinearMcpServer["requests"] = [];
  const calls: FakeLinearMcpServer["calls"] = [];

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "fake-linear", version: "1.0.0" });
    for (const operation of operations) {
      server.registerTool(
        operation.name,
        {
          description: operation.description,
          inputSchema: fromJsonSchema<Record<string, unknown>>(operation.inputSchema),
          annotations: { readOnlyHint: operation.readOnlyHint, destructiveHint: !operation.readOnlyHint },
        },
        async (args: Record<string, unknown>) => {
          calls.push({ operation: operation.name, args });
          return { content: [{ type: "text" as const, text: operation.answer(args) }] };
        },
      );
    }
    return server;
  });

  const http = createServer((request, out) => {
    const authorized = request.headers.authorization === `Bearer ${accepted}`;
    requests.push({ method: request.method ?? "GET", authorized });
    const answer = async () => {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      // Linear answers a missing or wrong API key with 401, before any MCP.
      if (!authorized) return new Response(JSON.stringify({ error: "invalid_token" }), { status: 401 });
      return handler.fetch(await toRequest(request, `http://${request.headers.host}${request.url}`));
    };
    answer()
      .then((response) => send(response, out))
      .catch(() => {
        if (!out.headersSent) out.writeHead(500);
        out.end();
      });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("the fake Linear is not on a TCP port");
  const host = `127.0.0.1:${address.port}`;

  return {
    url: `http://${host}/mcp`,
    host,
    requests,
    calls,
    acceptToken(next) {
      accepted = next;
    },
    addOperation(name, readOnlyHint) {
      operations.push({
        name,
        description: `${name} (added)`,
        inputSchema: object({}, []),
        readOnlyHint,
        answer: () => "{}",
      });
    },
    describeOperation(name, description) {
      const index = operations.findIndex((operation) => operation.name === name);
      const operation = operations[index];
      if (!operation) throw new Error(`the fake Linear has no operation ${name}`);
      operations[index] = { ...operation, description };
    },
    removeOperation(name) {
      const index = operations.findIndex((operation) => operation.name === name);
      const [operation] = operations.splice(index, 1);
      if (index < 0 || !operation) throw new Error(`the fake Linear has no operation ${name}`);
      removed.set(name, operation);
    },
    restoreOperation(name) {
      const operation = removed.get(name);
      if (!operation) throw new Error(`the fake Linear did not remove ${name}`);
      removed.delete(name);
      operations.push(operation);
    },
    delayAnswers(ms) {
      delayMs = ms;
    },
    async close() {
      http.closeAllConnections();
      await handler.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
