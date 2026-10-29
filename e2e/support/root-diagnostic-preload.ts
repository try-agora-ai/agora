// Loaded only by the end-to-end stack, never by a product entry point.
import { AsyncLocalStorage } from "node:async_hooks";
import { IncomingMessage, Server } from "node:http";
import { traceFields } from "@agora/telemetry";

// ADR-0033: services deliberately open independent traces. Correlate only their test logs, without changing spans.
const header = "x-agora-e2e-root-trace";
const incomingTrace = new AsyncLocalStorage<string>();
const emit = Server.prototype.emit;
Server.prototype.emit = function (event: string | symbol, ...args: unknown[]): boolean {
  const forward = () => Reflect.apply(emit, this, [event, ...args]);
  if (event !== "request") return forward();
  const request = args[0];
  if (!(request instanceof IncomingMessage)) return forward();
  const traceId = request.headers[header];
  if (typeof traceId !== "string" || !/^[a-f0-9]{32}$/.test(traceId)) return forward();
  return incomingTrace.run(traceId, forward);
};

const fetchOriginal = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const traceId = traceFields().trace_id;
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/v1/connectors/roots" || traceId === undefined)
    return fetchOriginal(input, init);
  const headers = new Headers(init?.headers);
  headers.set(header, traceId);
  return fetchOriginal(input, { ...init, headers });
};

const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (
  chunk: string | Uint8Array,
  encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
  callback?: (error?: Error | null) => void,
) => {
  const forward = () =>
    typeof encodingOrCallback === "function"
      ? write(chunk, encodingOrCallback)
      : write(chunk, encodingOrCallback, callback);
  const traceId = incomingTrace.getStore();
  if (traceId !== undefined) {
    try {
      const line = JSON.parse(String(chunk));
      chunk = `${JSON.stringify({ ...line, root_trace_id: traceId })}\n`;
    } catch {
      return forward(); // Non-JSON output stays as the service wrote it.
    }
  }
  return forward();
};
