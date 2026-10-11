type Reply = { status: number; body: unknown } | Error;

/**
 * The API faked at the network edge: a `fetch` that answers by path.
 * The typed client and the contract validation run for real on top of it.
 */
export function fakeApiFetch(routes: Record<string, Reply>) {
  const requests: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://web.test");
    const path = url.pathname + url.search;
    requests.push(path);
    const reply = routes[path];
    if (reply === undefined) throw new Error(`fakeApiFetch: unscripted call to ${path}. Add this path to the routes.`);
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fetchFn, requests };
}
