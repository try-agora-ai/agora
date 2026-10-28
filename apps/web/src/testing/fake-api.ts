type Reply = { status: number; body: unknown } | Error;

/**
 * The API faked at the network edge: a `fetch` that answers by method and path (`"POST /api/workspaces"`; a bare
 * path means GET). A list of replies is answered in order, one per call; a promise holds the answer until the
 * test resolves it. The typed client and the contract validation run for real on top of it.
 */
export function fakeApiFetch(routes: Record<string, Reply | Promise<Reply> | Array<Reply | Promise<Reply>>>) {
  const requests: string[] = [];
  const signals: AbortSignal[] = [];
  const keepaliveRequests: string[] = [];
  const bodies: unknown[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const request = new Request(new URL(input instanceof Request ? input.url : String(input), "http://web.test"), init);
    const url = new URL(request.url);
    const call = `${request.method} ${url.pathname}${url.search}`;
    requests.push(call);
    signals.push(request.signal);
    if (request.keepalive) keepaliveRequests.push(call);
    if (request.method !== "GET") bodies.push(await request.json().catch(() => undefined));
    const scripted = routes[call] ?? (request.method === "GET" ? routes[`${url.pathname}${url.search}`] : undefined);
    const reply = await (Array.isArray(scripted) ? scripted.shift() : scripted);
    if (reply === undefined) throw new Error(`fakeApiFetch: unscripted call to ${call}. Add it to the routes.`);
    if (reply instanceof Error) throw reply;
    // A 204 has no body; the Response constructor refuses one.
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  };
  // #298: an upload goes through `fetchFn` as any call; the test tells how much of it went out with `uploads[i]`.
  const uploads: Array<(sent: number, total: number) => void> = [];
  const progressFetch = (onProgress: (sent: number, total: number) => void): typeof fetch => {
    uploads.push(onProgress);
    return fetchFn;
  };
  return { fetch: fetchFn, progressFetch, uploads, requests, signals, keepaliveRequests, bodies };
}
