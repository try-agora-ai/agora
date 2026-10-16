import { createRealtime } from "@/lib/realtime.ts";

/** The browser's EventSource, faked at the network edge: the test feeds and drops each connection. */
export class FakeEventSource {
  closed = false;
  onerror: ((event: Event) => unknown) | null = null;
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();

  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  /** An SSE event from the server, as the browser hands it over. */
  emit(type: string, data: unknown, id?: string) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data: JSON.stringify(data), lastEventId: id ?? "" }));
    }
  }
  /** The network drops: the browser reports an error. */
  drop() {
    this.onerror?.(new Event("error"));
  }
}

/**
 * The real realtime client over faked connections; `opened` lists every connection, the newest last, and `typing`
 * every typing signal the tab sent.
 */
export function fakeRealtime() {
  const opened: FakeEventSource[] = [];
  const typing: Array<{ roomId: string; typing: boolean }> = [];
  const realtime = createRealtime({
    open: (url) => {
      const source = new FakeEventSource(url);
      opened.push(source);
      return source;
    },
    signals: {
      heartbeat: async () => "kept" as const,
      typing: (roomId, isTyping) => typing.push({ roomId, typing: isTyping }),
    },
  });
  const latest = () => {
    const source = opened.at(-1);
    if (!source) throw new Error("fakeRealtime: no connection was opened");
    return source;
  };
  return { realtime, opened, latest, typing };
}
