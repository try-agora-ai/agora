// #1043: the WebSocket of OpenAI's Realtime API, as both of its adapters (the voice and the transcriber) use it:
// Node's own client, no SDK, so no dependency; a fake at the network edge in tests.

/** What a listener gets: a message's data, or the close code of a socket that closed. */
export type RealtimeSocketEvent = { data?: unknown; code?: number | undefined };

/** The part of a WebSocket the adapters use. */
export type RealtimeSocket = {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: RealtimeSocketEvent) => void): void;
};

export function nodeSocket(url: string, headers: Record<string, string>): RealtimeSocket {
  // Node's WebSocket (undici) takes the headers in its init; the DOM's type, which the web's typecheck compiles this
  // with, knows only protocols. Built by reflection so both read it.
  const socket: WebSocket = Reflect.construct(WebSocket, [url, { headers }]);
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(),
    addEventListener: (type, listener) =>
      socket.addEventListener(type, (event: Event) =>
        listener({
          data: "data" in event ? event.data : undefined,
          code: "code" in event && typeof event.code === "number" ? event.code : undefined,
        }),
      ),
  };
}

const asCode = (value: string) =>
  value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .slice(0, 64);

/**
 * #1219: the vendor's error code of a parsed server event (`invalid_api_key` → `INVALID_API_KEY`), as the log's short code, or
 * undefined. Only the code, which is the vendor's fixed vocabulary: the message may quote what was said (ADR-0014).
 * Without it, a wrong key or model on a deploy shows only that the voice or the listening was lost.
 */
export function vendorErrorCode(event: object): string | undefined {
  if (!("error" in event)) return undefined;
  const error = event.error;
  if (typeof error !== "object" || error === null) return undefined;
  if ("code" in error && typeof error.code === "string" && error.code !== "") return asCode(error.code);
  if ("type" in error && typeof error.type === "string" && error.type !== "") return asCode(error.type);
  return undefined;
}

/** #1219: a socket that closed with no error event before it, by its close code (`SOCKET_CLOSED_1006`). */
export function closedCode(event: RealtimeSocketEvent): string {
  return event.code === undefined ? "SOCKET_CLOSED" : `SOCKET_CLOSED_${event.code}`;
}
