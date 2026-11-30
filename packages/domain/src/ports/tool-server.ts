// A remote MCP server a Tool is bound to (#382, ADR-0063): what it offers and the call of one of its operations. The
// implementation speaks MCP over Streamable HTTP, with the Tool's token as a bearer; no type of the MCP SDK appears
// here. The token travels only inside `server` and is never part of an error.

import type { Result } from "../platform/result.ts";

/** Where the server is and the token it takes, as the Owner gave them or the vault keeps it. */
export type ToolServerAccess = { url: string; token: string };

/**
 * One operation the server offers, as it describes it. `readOnlyHint` is the server's own word that the operation only
 * reads, which the MCP specification says is not to be trusted: it is a suggestion to the Owner, never the
 * classification (P7).
 */
export type ToolServerOperation = {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean;
};

/**
 * Why the server was not used. `server_refused`: the address is not `https` on a public address (or a host allowed in
 * development), and nothing was opened; `token_refused`: the server answered 401, the token itself refused;
 * `forbidden`: it answered 403, the account has no access to what was asked, and the token stands (#1402);
 * `rate_limited`: it answered 429, with the seconds its `Retry-After` asked to wait, when it gave them, and did nothing;
 * `operation_missing`: it does not have the operation called any more; `server_unavailable`: it did not answer in
 * time, or answered with something that is not MCP.
 */
export type ToolServerError =
  | { code: "server_refused" | "token_refused" | "forbidden" | "operation_missing" | "server_unavailable" }
  | { code: "rate_limited"; retryAfterSeconds: number | null };

/**
 * What an operation gave back: its text, with a line naming what was not text (images, resources, audio), and whether
 * the server said the call failed.
 */
export type ToolCallResult = { text: string; isError: boolean };

export type ToolServer = {
  /** Every operation the server offers, in the order it lists them. */
  listOperations(server: ToolServerAccess): Promise<Result<ToolServerOperation[], ToolServerError>>;
  /** Calls `operation` once with `args`, within `timeoutMs` (30 s when not given, E2). */
  callOperation(
    server: ToolServerAccess,
    call: { operation: string; args: Record<string, unknown>; timeoutMs?: number },
  ): Promise<Result<ToolCallResult, ToolServerError>>;
};
