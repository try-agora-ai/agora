import type { AppType } from "@agora/api/client";
import { GreetingResponse, HealthResponse } from "@agora/contracts";
import { hc } from "hono/client";

export type ApiClientOptions = {
  /** Where the API answers. The default is `/api`, on the same origin as the web. */
  baseUrl?: string;
  /** Only tests pass it: the network faked at the edge. */
  fetch?: typeof fetch;
};

/** Typed client derived from the API routes, with no code generation. */
export function createApiClient(options: ApiClientOptions = {}) {
  return hc<AppType>(options.baseUrl ?? "/api", options.fetch ? { fetch: options.fetch } : {});
}
export type ApiClient = ReturnType<typeof createApiClient>;

export type ApiFailure = "unreachable" | "unexpected";
export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

// The typed client only provides types. The status and the response format are checked here,
// with the same schemas the API uses.
async function read<T>(
  request: () => Promise<Response>,
  accepted: readonly number[],
  schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } },
): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (!accepted.includes(res.status)) return { ok: false, failure: "unexpected" };
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, failure: "unexpected" };
}

/** `GET /health` answers in the same format with 200 and with 503. */
export const fetchHealth = (client: ApiClient) => read(() => client.health.$get(), [200, 503], HealthResponse);

export const fetchGreeting = (client: ApiClient, name: string) =>
  read(() => client.example.greeting.$get({ query: { name } }), [200], GreetingResponse);
