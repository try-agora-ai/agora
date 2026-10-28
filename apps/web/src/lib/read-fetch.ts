/** GET deadlines cover the body as well as headers. Mutations retain their existing semantics. */
export function readFetch(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    // The invite preview is a reading sent by POST to keep the token out of URLs (ADR-0026).
    const preview = method === "POST" && String(input).endsWith("/invites/preview");
    if (method !== "GET" && !preview) return send(input, init);
    const controller = new AbortController();
    const caller = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), 15_000);
    let onAbort: () => void = () => undefined;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([
        cancelled,
        (async () => {
          signal.throwIfAborted();
          const response = await send(input, { ...init, signal });
          const body = await response.arrayBuffer();
          return new Response(response.status === 204 ? null : body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  };
}
