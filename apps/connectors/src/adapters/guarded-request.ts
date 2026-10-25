/** The statuses that send a request on to its `Location` (Fetch, "redirect status"). */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** The most redirects one request follows; Google sends a download on once or twice, Notion not at all. */
const MAX_REDIRECTS = 5;

/** The provider gave no answer: the network failed, the request timed out, or it was sent on too many times. */
export class NoAnswer extends Error {}

export type GuardedRequest = {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
  /** #316: runs before each request leaves, each redirect included; what it throws ends the request unsent. */
  beforeEachCall: () => Promise<void>;
};

/**
 * #316: the one way a request leaves for Notion or Drive. fetch's own following of a redirect sends the next request
 * without `beforeEachCall`, so a download held until the removal of its Connection answered would still go on to the
 * address Google gave; redirects are followed here instead, as fetch does: a 303, or a 301 or a 302 of a POST, goes on
 * as a GET without the body, and a redirect to another origin goes without the token.
 */
export async function guardedRequest(url: string, request: GuardedRequest): Promise<Response> {
  let next = new URL(url);
  let { method, headers, body } = request;
  for (let redirects = 0; ; redirects++) {
    await request.beforeEachCall();
    let response: Response;
    try {
      response = await fetch(next, { method, headers, body: body ?? null, signal: request.signal, redirect: "manual" });
    } catch (error) {
      throw new NoAnswer(`No answer to ${method} ${next.pathname}`, { cause: error });
    }
    const location = response.headers.get("location");
    if (!REDIRECTS.has(response.status) || location === null) return response;
    await response.body?.cancel();
    if (redirects >= MAX_REDIRECTS) throw new NoAnswer(`Too many redirects of ${method} ${next.pathname}`);
    const target = new URL(location, next);
    if (target.origin !== next.origin) {
      const { authorization: _, ...rest } = headers;
      headers = rest;
    }
    if (response.status === 303 || (method === "POST" && (response.status === 301 || response.status === 302))) {
      const { "content-type": _, ...rest } = headers;
      headers = rest;
      method = "GET";
      body = undefined;
    }
    next = target;
  }
}
