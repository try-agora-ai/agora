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

/**
 * #1219: the vendor's error codes and types we name in the log, each as our own constant. Only these: the fields come
 * from the vendor, and any other text, which could quote what was said, becomes `VENDOR_ERROR` (ADR-0014).
 */
const KNOWN_CODES: Readonly<Record<string, string>> = {
  invalid_api_key: "INVALID_API_KEY",
  insufficient_quota: "INSUFFICIENT_QUOTA",
  rate_limit_exceeded: "RATE_LIMIT_EXCEEDED",
  model_not_found: "MODEL_NOT_FOUND",
  invalid_model: "INVALID_MODEL",
  model_not_available: "MODEL_NOT_AVAILABLE",
  unsupported_model: "UNSUPPORTED_MODEL",
  invalid_value: "INVALID_VALUE",
  unknown_parameter: "UNKNOWN_PARAMETER",
  missing_required_parameter: "MISSING_REQUIRED_PARAMETER",
  session_expired: "SESSION_EXPIRED",
  server_error: "SERVER_ERROR",
  invalid_request_error: "INVALID_REQUEST_ERROR",
  authentication_error: "AUTHENTICATION_ERROR",
  permission_error: "PERMISSION_ERROR",
  insufficient_permissions: "INSUFFICIENT_PERMISSIONS",
  rate_limit_error: "RATE_LIMIT_ERROR",
};

const known = (value: unknown) =>
  typeof value === "string" && Object.hasOwn(KNOWN_CODES, value) ? KNOWN_CODES[value] : undefined;

/**
 * #1219: the vendor's error code of a parsed server event (`invalid_api_key` → `INVALID_API_KEY`), as the log's short
 * code, or undefined when the event carries no error. The code when it is a known one, else the error's type when
 * known, else `VENDOR_ERROR`: never the vendor's text. Without it, a wrong key or model on a deploy shows only that the
 * voice or the listening was lost.
 */
export function vendorErrorCode(event: object): string | undefined {
  if (!("error" in event)) return undefined;
  const error = event.error;
  if (typeof error !== "object" || error === null) return undefined;
  return (
    known("code" in error ? error.code : undefined) ?? known("type" in error ? error.type : undefined) ?? "VENDOR_ERROR"
  );
}

/** #1219: a socket that closed with no error event before it, by its close code (`SOCKET_CLOSED_1006`). */
export function closedCode(event: RealtimeSocketEvent): string {
  return event.code === undefined ? "SOCKET_CLOSED" : `SOCKET_CLOSED_${event.code}`;
}
