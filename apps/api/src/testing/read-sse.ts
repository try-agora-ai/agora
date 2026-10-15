/** One frame of an SSE stream: an event, or a comment line (`: ping`). */
export type SseFrame = { event?: string; id?: string; data?: string; comment?: string };

function parseFrame(block: string): SseFrame {
  const frame: SseFrame = {};
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) frame.comment = line.slice(1).trim();
    else if (line.startsWith("event:")) frame.event = line.slice(6).trim();
    else if (line.startsWith("id:")) frame.id = line.slice(3).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (data.length > 0) frame.data = data.join("\n");
  return frame;
}

/**
 * Reads an SSE response a few frames at a time. An SSE stream never ends, so a test asks for the next frames
 * with a time limit, which fails showing what already arrived, and closes the reader at the end.
 */
export function openSse(res: Response) {
  if (!res.body) throw new Error("openSse: the response has no body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  const frames: SseFrame[] = [];

  /** Reads one chunk into `frames`; false when `deadline` passed first. */
  async function pull(deadline: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(deadline - Date.now(), 0));
    });
    const chunk = await Promise.race([reader.read(), timeout]);
    clearTimeout(timer);
    if (chunk === "timeout") return false;
    if (chunk.done) {
      done = true;
      return true;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      frames.push(parseFrame(buffer.slice(0, end)));
      buffer = buffer.slice(end + 2);
    }
    return true;
  }

  const takeEvent = () => {
    for (let frame = frames.shift(); frame; frame = frames.shift()) if (frame.comment === undefined) return frame;
    return undefined;
  };

  return {
    /** The next `count` events, skipping comments. */
    async events(count: number, timeoutMs = 3_000): Promise<SseFrame[]> {
      const deadline = Date.now() + timeoutMs;
      const taken: SseFrame[] = [];
      while (taken.length < count) {
        const frame = takeEvent();
        if (frame) {
          taken.push(frame);
          continue;
        }
        if (done) throw new Error(`openSse: the stream ended; events so far: ${JSON.stringify(taken)}`);
        if (!(await pull(deadline))) {
          throw new Error(`openSse: timed out after ${timeoutMs} ms; events so far: ${JSON.stringify(taken)}`);
        }
      }
      return taken;
    },
    /** The next frame, comment or event. */
    async frame(timeoutMs = 3_000): Promise<SseFrame> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const frame = frames.shift();
        if (frame) return frame;
        if (done || !(await pull(deadline))) throw new Error(`openSse: no frame within ${timeoutMs} ms`);
      }
    },
    /**
     * Whether the server ended the stream within `timeoutMs`. Comments are ignored; an event fails the test,
     * because nothing should arrive anymore.
     */
    async ended(timeoutMs = 3_000): Promise<boolean> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const event = takeEvent();
        if (event) throw new Error(`openSse: expected no more events, got ${JSON.stringify(event)}`);
        if (done) return true;
        if (!(await pull(deadline))) return false;
      }
    },
    /** Closes the connection from the client side, like a tab that goes away or a network that drops. */
    async close(): Promise<void> {
      await reader.cancel();
    },
  };
}
