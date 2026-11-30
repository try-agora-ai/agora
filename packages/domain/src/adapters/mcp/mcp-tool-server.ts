import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import {
  Client,
  type FetchLike,
  INVALID_PARAMS,
  InsufficientScopeError,
  ProtocolError,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { err, ok, type Result } from "../../platform/result.ts";
import type {
  ToolCallResult,
  ToolServer,
  ToolServerAccess,
  ToolServerError,
  ToolServerOperation,
} from "../../ports/tool-server.ts";
import { bareHostname, checkServerUrl, isPublicAddress } from "./server-address.ts";

// #382, ADR-0063: the only file that imports the MCP client (E2). It speaks MCP over Streamable HTTP, with the Tool's
// token as a bearer, through a fetch of its own that opens the connection only to the addresses checked before it,
// never to what the name resolves to later. A failure is mapped to a code here and never logged: the error of the SDK
// can quote the address, and the address can carry what the Owner put in it.

/** #1402: how many pages of operations a listing reads before it takes the server for one that never ends. */
const MAX_LIST_PAGES = 100;

/**
 * #1402: `tools/list` answered as the server gave it. The SDK's own schema refuses the whole page for one operation
 * whose input schema is not an object, so one bad operation would keep the Tool from being created; the operations are
 * read here instead, one by one, and the domain marks the invalid ones (ADR-0063, as amended). A Standard Schema that
 * takes any value, so no validation library is needed.
 */
const ANY_RESULT = {
  "~standard": { version: 1 as const, vendor: "agora", validate: (value: unknown) => ({ value }) },
};

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One entry of a `tools/list` page as an operation; `undefined` for one without a name or a schema object. */
function operationOf(entry: unknown): ToolServerOperation | undefined {
  if (!isJsonObject(entry) || typeof entry.name !== "string" || entry.name === "") return undefined;
  if (!isJsonObject(entry.inputSchema)) return undefined;
  const annotations = isJsonObject(entry.annotations) ? entry.annotations : {};
  return {
    name: entry.name,
    description: typeof entry.description === "string" ? entry.description : null,
    inputSchema: { ...entry.inputSchema },
    readOnlyHint: annotations.readOnlyHint === true,
  };
}

/** E2: what an operation may take, when the caller does not say; a write is given 60 s by its caller (#386). */
const DEFAULT_TIMEOUT_MS = 30_000;

const CLIENT_INFO = { name: "agora", version: "1.0.0" };

type Resolve = (hostname: string) => Promise<string[]>;

const resolveAll: Resolve = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map((each) => each.address);

/** A `lookup` for `net` that answers only `addresses`, already checked, whatever the name resolves to now. */
function pinnedLookup(addresses: string[]): LookupFunction {
  return (_hostname, options, callback) => {
    const entries = addresses.map((address) => ({ address, family: isIP(address) }));
    if (options.all) {
      callback(null, entries);
      return;
    }
    const [first] = entries;
    if (!first) {
      callback(Object.assign(new Error("no address"), { code: "ENOTFOUND" }), "", 0);
      return;
    }
    callback(null, first.address, first.family);
  };
}

/**
 * A fetch over `node:http` that connects only to `addresses` (or resolves as usual for an allowed host, when they are
 * absent) and never follows a redirect, so the transport cannot be led to another address. The body of the answer
 * streams, as Streamable HTTP's server-sent events need.
 */
function pinnedFetch(
  addresses: string[] | undefined,
  signal: AbortSignal,
  onRefused: (refusal: HttpRefusal) => void,
): FetchLike {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const aborted = AbortSignal.any([signal, request.signal]);
    aborted.throwIfAborted();
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = send(url, {
        method: request.method,
        headers,
        ...(addresses ? { lookup: pinnedLookup(addresses) } : {}),
      });
      // The transport aborts when it closes, with an answer's stream maybe still open: the connection is dropped by
      // hand, and its errors are kept for whoever waits or reads, so none reaches the process as uncaught.
      const drop = () => outgoing.destroy();
      aborted.addEventListener("abort", drop, { once: true });
      outgoing.on("close", () => aborted.removeEventListener("abort", drop));
      outgoing.on("response", (incoming) => {
        incoming.on("error", () => undefined);
        resolve(incoming);
      });
      outgoing.on("error", reject);
      outgoing.end(body);
    });
    const answerHeaders = new Headers();
    for (let index = 0; index + 1 < response.rawHeaders.length; index += 2) {
      const [name, value] = [response.rawHeaders[index], response.rawHeaders[index + 1]];
      if (name !== undefined && value !== undefined) answerHeaders.append(name, value);
    }
    const status = response.statusCode ?? 502;
    // #1402: a 403 or 429 is kept as it arrives, with how long to wait: the SDK's error keeps the status only, and comes
    // only once it has read the body, which may never end before the deadline.
    // Only a POST carries the client's requests, the operation's among them; the stream it may open beside them with a GET
    // is not the call, and its refusal must not stand for the call's.
    if (request.method === "POST" && (status === 403 || status === 429)) {
      onRefused({ status, retryAfter: answerHeaders.get("retry-after") });
    }
    const empty = status === 204 || status === 304 || request.method === "HEAD";
    if (empty) response.resume();
    return new Response(empty ? null : streamOf(response), {
      status,
      headers: answerHeaders,
    });
  };
}

/** The body of an answer as it arrives, pulled chunk by chunk; cancelling it drops the connection. */
function streamOf(message: IncomingMessage): ReadableStream<Uint8Array> {
  const chunks: AsyncIterator<Buffer> = message[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      const next = await chunks.next();
      if (next.done) controller.close();
      else controller.enqueue(new Uint8Array(next.value));
    },
    cancel() {
      message.destroy();
    },
  });
}

/** The seconds a `Retry-After` asks to wait, when it gives them as seconds; a date or anything else gives none. */
function secondsOf(retryAfter: string | null): number | null {
  return retryAfter !== null && /^\d{1,9}$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : null;
}

/** #1402: a 403 or 429 the server answered, as the connection received it. */
type HttpRefusal = { status: 403 | 429; retryAfter: string | null };

/**
 * Why the server was not used, from what the SDK threw and the refusal the connection received. #1402 (amends
 * ADR-0063): only a 401 refuses the token; a 403 (with or without the OAuth challenge of a missing scope) is the account
 * without access to what was asked, a 429 a limit that did nothing, and an unknown tool (-32602, "not found", as the
 * MCP specification answers it) an operation the server no longer has. A 403 or 429 received stands even when the SDK
 * gave up on its body, by the deadline or otherwise.
 */
function failureOf(error: unknown, refusal: HttpRefusal | undefined): ToolServerError {
  if (error instanceof UnauthorizedError && !(error instanceof InsufficientScopeError))
    return { code: "token_refused" };
  if (error instanceof SdkHttpError && error.status === 401) return { code: "token_refused" };
  if (refusal?.status === 429) return { code: "rate_limited", retryAfterSeconds: secondsOf(refusal.retryAfter) };
  if (refusal?.status === 403 || error instanceof InsufficientScopeError) return { code: "forbidden" };
  if (
    error instanceof ProtocolError &&
    error.code === INVALID_PARAMS &&
    /not found|unknown tool/i.test(error.message)
  ) {
    return { code: "operation_missing" };
  }
  return { code: "server_unavailable" };
}

/** How the blocks that are not text are named in the line that stands for them. */
const NOT_TEXT: Record<string, string> = {
  image: "image",
  audio: "audio clip",
  resource: "resource",
  resource_link: "resource",
};

/**
 * The text of an operation's answer: its text blocks, or its structured content when it has no text; then, #1402
 * (P11), one line counting the blocks that are not text, so an answer of only an image is not an empty "ok".
 */
function textOf(result: { content?: unknown; structuredContent?: unknown }): string {
  const blocks: Array<{ type?: unknown; text?: unknown }> = Array.isArray(result.content) ? result.content : [];
  const texts = blocks.flatMap((block) =>
    block.type === "text" && typeof block.text === "string" ? [block.text] : [],
  );
  const text =
    texts.length > 0
      ? texts.join("\n")
      : result.structuredContent === undefined
        ? ""
        : JSON.stringify(result.structuredContent);
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (block.type === "text") continue;
    const kind = (typeof block.type === "string" && NOT_TEXT[block.type]) || "other item";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  if (counts.size === 0) return text;
  const named = [...counts].map(([kind, count]) => `${count} ${kind}${count === 1 ? "" : "s"}`);
  const line = `[${named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`} not shown]`;
  return text === "" ? line : `${text}\n${line}`;
}

export function createMcpToolServer(options: {
  /** TOOL_SERVER_ALLOWED_HOSTS: `host:port` served over plain HTTP on this machine, in development and the tests. */
  allowedHosts: readonly string[];
  timeoutMs?: number;
  /** How a name resolves; the system's resolver when not given. */
  resolve?: Resolve;
}): ToolServer {
  const allowedHosts = new Set(options.allowedHosts);
  const resolve = options.resolve ?? resolveAll;

  /** Runs `use` with a client connected to the server, within `timeoutMs`, and always closes it. */
  async function withClient<T>(
    access: ToolServerAccess,
    timeoutMs: number,
    use: (client: Client, requestOptions: { timeout: number; signal: AbortSignal }) => Promise<T>,
  ): Promise<Result<T, ToolServerError>> {
    const checked = checkServerUrl(access.url, allowedHosts);
    if (!checked) return err({ code: "server_refused" });
    // E2: the deadline covers the whole call, from resolving the name to the last byte of the answer.
    const deadline = AbortSignal.timeout(timeoutMs);
    const timedOut = new Promise<never>((_, reject) => {
      deadline.addEventListener("abort", () => reject(deadline.reason), { once: true });
    });
    // Raced only while the name resolves; a call that never waits on it would leave its rejection unhandled, which
    // ends the process, when the deadline passes later.
    timedOut.catch(() => undefined);
    let addresses: string[] | undefined;
    if (!checked.allowed) {
      const hostname = bareHostname(checked.url);
      try {
        addresses = isIP(hostname) === 0 ? await Promise.race([resolve(hostname), timedOut]) : [hostname];
      } catch {
        return err({ code: "server_unavailable" });
      }
      // Every address the name has must be public: the connection may take any of them.
      if (addresses.length === 0 || !addresses.every(isPublicAddress)) return err({ code: "server_refused" });
    }
    let refusal: HttpRefusal | undefined;
    const transport = new StreamableHTTPClientTransport(checked.url, {
      authProvider: { token: async () => access.token },
      fetch: pinnedFetch(addresses, deadline, (refused) => {
        refusal = refused;
      }),
      redirectPolicy: "same-origin",
    });
    const client = new Client(CLIENT_INFO);
    try {
      const requestOptions = { timeout: timeoutMs, signal: deadline };
      return ok(
        await Promise.race([
          (async () => {
            await client.connect(transport, requestOptions);
            return use(client, requestOptions);
          })(),
          timedOut,
        ]),
      );
    } catch (error) {
      return err(failureOf(error, refusal));
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  return {
    async listOperations(access) {
      return withClient(access, options.timeoutMs ?? DEFAULT_TIMEOUT_MS, async (client, requestOptions) => {
        const operations: ToolServerOperation[] = [];
        const seen = new Set<string>();
        let pages = 0;
        let cursor: string | undefined;
        do {
          // #1402: a cursor given again, or more pages than the limit (the first one counted), is a listing that never
          // ends: refused at once.
          if (pages >= MAX_LIST_PAGES || (cursor !== undefined && seen.has(cursor))) {
            throw new Error("the server's list of operations does not end");
          }
          pages++;
          if (cursor !== undefined) seen.add(cursor);
          const page = await client.request(
            { method: "tools/list", params: cursor === undefined ? {} : { cursor } },
            ANY_RESULT,
            requestOptions,
          );
          // #1402: a page that is not a list of operations, or whose cursor is not text, is not a shorter list: taken
          // as one, it would mark the Tool's operations removed. Only a bad entry is left out.
          if (!isJsonObject(page) || !Array.isArray(page.tools)) throw new Error("a page that lists no operations");
          if (page.nextCursor !== undefined && typeof page.nextCursor !== "string") {
            throw new Error("a page whose cursor is not text");
          }
          for (const entry of page.tools) {
            const operation = operationOf(entry);
            if (operation) operations.push(operation);
          }
          cursor = page.nextCursor;
        } while (cursor !== undefined);
        // #1407: the SDK checks each page alone; a list that names an operation twice, even across pages, is not one,
        // and nothing of it is used (server_unavailable, as an answer that is not MCP).
        if (new Set(operations.map((each) => each.name)).size !== operations.length) {
          throw new Error("the server listed an operation twice");
        }
        return operations;
      });
    },

    async callOperation(access, call) {
      return withClient(
        access,
        call.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        async (client, requestOptions): Promise<ToolCallResult> => {
          const result = await client.callTool({ name: call.operation, arguments: call.args }, requestOptions);
          return { text: textOf(result), isError: result.isError === true };
        },
      );
    },
  };
}
