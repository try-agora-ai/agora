import { err, ok } from "../../platform/result.ts";
import type {
  ToolCallResult,
  ToolServer,
  ToolServerAccess,
  ToolServerError,
  ToolServerOperation,
} from "../../ports/tool-server.ts";

type Server = { token: string; operations: ToolServerOperation[]; results: Map<string, ToolCallResult> };

/**
 * The remote MCP servers, faked in memory (#382). A test declares each server with the token it takes and what it
 * offers; a call to an address nobody declared fails loudly. What the servers received is in `requests`, by address
 * and kind, never with the token: a test asserts that a refusal reached no server.
 */
export class FakeToolServer implements ToolServer {
  readonly requests: Array<{ url: string; kind: "list" | "call"; operation?: string; args?: unknown }> = [];
  private readonly servers = new Map<string, Server>();
  private readonly failures: ToolServerError["code"][] = [];

  /** A server at `url` that takes `token` and offers `operations`. Declared again, it offers the new list. */
  serve(url: string, token: string, operations: ToolServerOperation[]): void {
    const known = this.servers.get(url);
    this.servers.set(url, { token, operations, results: known?.results ?? new Map() });
  }

  /** What `operation` of the server at `url` answers. */
  willAnswer(url: string, operation: string, result: ToolCallResult): void {
    this.declared(url).results.set(operation, result);
  }

  /** The next request fails with `code`, before reaching any server, as the real one fails for an address it refuses. */
  failNext(code: ToolServerError["code"]): void {
    this.failures.push(code);
  }

  private declared(url: string): Server {
    const server = this.servers.get(url);
    if (!server) throw new Error(`FakeToolServer: no server declared at ${url}`);
    return server;
  }

  private reach(access: ToolServerAccess): Server | ToolServerError {
    const failure = this.failures.shift();
    if (failure) return { code: failure };
    const server = this.declared(access.url);
    return server.token === access.token ? server : { code: "token_refused" };
  }

  async listOperations(access: ToolServerAccess) {
    const server = this.reach(access);
    if ("code" in server) return err(server);
    this.requests.push({ url: access.url, kind: "list" });
    return ok(server.operations.map((operation) => ({ ...operation })));
  }

  async callOperation(access: ToolServerAccess, call: { operation: string; args: Record<string, unknown> }) {
    const server = this.reach(access);
    if ("code" in server) return err(server);
    this.requests.push({ url: access.url, kind: "call", operation: call.operation, args: call.args });
    const result = server.results.get(call.operation);
    if (!result) throw new Error(`FakeToolServer: no answer for ${call.operation} at ${access.url}`);
    return ok(result);
  }
}
