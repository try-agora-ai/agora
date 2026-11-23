// #1043: the WebSocket of OpenAI's Realtime API, as both of its adapters (the voice and the transcriber) use it:
// Node's own client, no SDK, so no dependency; a fake at the network edge in tests.

/** The part of a WebSocket the adapters use. */
export type RealtimeSocket = {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
};

export function nodeSocket(url: string, headers: Record<string, string>): RealtimeSocket {
  // Node's WebSocket (undici) takes the headers in its init; the DOM's type, which the web's typecheck compiles this
  // with, knows only protocols. Built by reflection so both read it.
  const socket: WebSocket = Reflect.construct(WebSocket, [url, { headers }]);
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(),
    addEventListener: (type, listener) =>
      socket.addEventListener(type, (event: Event) => listener({ data: "data" in event ? event.data : undefined })),
  };
}
